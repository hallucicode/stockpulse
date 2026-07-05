// Phase 15c — data-driven weight tuner.
//
// Given the current SCORING_WEIGHTS and a fresh per-signal attribution
// from a completed backtest, propose a new set of weights that shifts
// influence toward signals with positive expectancy and away from
// (or entirely off of) signals with negative expectancy.
//
// This is a **single-pass, one-shot adjustment**, not a grid search.
// The user runs it once per backtest, reviews the diff, applies it to
// config.ts, re-runs, iterates. This lets them stay in control of the
// tuning process (essential when overfitting a 1-year window is easy).
//
// Pure module: no I/O, no clock.

import type { SignalAttribution } from "./backtest-attribution";

/**
 * Mapping from `TechnicalSignal.label` (as it appears in
 * `BacktestTrade.signalsAtEntry`) to the corresponding key in
 * `SCORING_WEIGHTS`. Keep in sync with `analyzeStock` in `analysis.ts`
 * — this is the single point of translation between "what the trade
 * carries" and "what the config knob is called".
 *
 * Labels not in this map are ignored by the tuner (e.g. "RSI Neutral"
 * doesn't correspond to a weight; it's an informational badge). The
 * `unmapped` field of the returned diff surfaces any observed labels
 * we didn't know about so drift is visible.
 */
export const SIGNAL_LABEL_TO_WEIGHT_KEY: Readonly<Record<string, string>> = {
  "RSI Oversold": "rsiOversold",
  "RSI Low": "rsiLow",
  "RSI High": "rsiHigh",
  "RSI Overbought": "rsiOverbought",
  "Below Lower Bollinger": "bollingerLower",
  "Above Upper Bollinger": "bollingerUpper",
  "Bullish SMA Cross": "smaCrossBullish",
  "Bearish SMA Cross": "smaCrossBearish",
  "MACD Bullish": "macdBullish",
  "MACD Bearish": "macdBearish",
  "Sharp Weekly Dip": "weeklyDip",
  "Sharp Weekly Rally": "weeklyRally",
  "Capitulation Volume": "capitulationVolume",
};

export interface WeightSuggestion {
  /** SCORING_WEIGHTS key (e.g. "rsiOversold"). */
  weightKey: string;
  /** TechnicalSignal.label (e.g. "RSI Oversold"). */
  signal: string;
  oldWeight: number;
  newWeight: number;
  delta: number;
  /** Attribution stats that drove the decision. */
  expectancy: number;
  tradeCount: number;
  reason: string;
}

export interface WeightTunerResult {
  suggestions: WeightSuggestion[];
  /**
   * Signal labels that appeared in attribution but aren't in the
   * label-to-key map. Surfaces schema drift (e.g. a new signal added
   * to analyzeStock without updating this file).
   */
  unmappedSignals: string[];
  /**
   * Weight keys in currentWeights that had no attribution data
   * (because the signal never fired in the test window). Left
   * unchanged — the tuner doesn't touch what it doesn't measure.
   */
  untouchedKeys: string[];
}

interface TuneOptions {
  /**
   * Minimum tradeCount for a signal before its attribution influences
   * the weight. Below this, sample is too small to trust. Default: 10.
   */
  minTradeCount?: number;
  /**
   * Signals with expectancy < this get their weight fully zeroed.
   * Between this and 0 they get halved. Default: -20 (dollars per trade).
   */
  strongNegativeThreshold?: number;
  /**
   * Positive-EV signals get scaled by this factor per $1 of expectancy.
   * Default: 0.5 (a signal earning +$50 per trade gets ×(1 + 0.5) = ×1.5).
   * Kept modest to avoid overfitting.
   */
  positiveScaleFactor?: number;
  /** Cap on how much any single weight can change in one pass. Default 3×. */
  maxMultiplier?: number;
}

/**
 * Suggest updated weights based on observed per-signal attribution.
 *
 * Rules:
 *   - Expectancy ≥ 0 AND tradeCount ≥ minTradeCount →
 *       newWeight = clamp(oldWeight × (1 + expectancy × positiveScaleFactor / 100),
 *                         min = oldWeight, max = oldWeight × maxMultiplier).
 *     (Never *reduce* an already-positive signal — only boost it.)
 *   - Expectancy < 0 AND expectancy ≥ strongNegativeThreshold →
 *       newWeight = oldWeight × 0.5 (halve it — under-perform, not disaster).
 *   - Expectancy < strongNegativeThreshold →
 *       newWeight = 0 (kill the signal — it's actively losing money).
 *   - tradeCount < minTradeCount → left unchanged (insufficient sample).
 *
 * Rounds to the nearest integer at the end (SCORING_WEIGHTS are integer).
 */
export function suggestWeights(
  currentWeights: Record<string, number>,
  attribution: SignalAttribution[],
  options: TuneOptions = {}
): WeightTunerResult {
  const {
    minTradeCount = 10,
    strongNegativeThreshold = -20,
    positiveScaleFactor = 0.5,
    maxMultiplier = 3,
  } = options;

  const suggestions: WeightSuggestion[] = [];
  const unmappedSignals: string[] = [];
  const touchedKeys = new Set<string>();

  for (const row of attribution) {
    const weightKey = SIGNAL_LABEL_TO_WEIGHT_KEY[row.signal];
    if (!weightKey) {
      unmappedSignals.push(row.signal);
      continue;
    }
    const oldWeight = currentWeights[weightKey];
    if (typeof oldWeight !== "number") continue;
    touchedKeys.add(weightKey);

    // Insufficient sample — surface but don't change.
    if (row.tradeCount < minTradeCount) {
      suggestions.push({
        weightKey,
        signal: row.signal,
        oldWeight,
        newWeight: oldWeight,
        delta: 0,
        expectancy: row.expectancy,
        tradeCount: row.tradeCount,
        reason: `insufficient sample (${row.tradeCount} < ${minTradeCount} trades)`,
      });
      continue;
    }

    let newWeight: number;
    let reason: string;

    if (row.expectancy >= 0) {
      // Boost proportional to expectancy. Never reduce a positive-EV
      // signal (this pass is one-directional for winners).
      const factor = 1 + (row.expectancy * positiveScaleFactor) / 100;
      const boosted = oldWeight * Math.min(factor, maxMultiplier);
      newWeight =
        oldWeight >= 0
          ? Math.max(boosted, oldWeight)
          : Math.min(boosted, oldWeight);
      reason = `+EV: expectancy=+$${row.expectancy.toFixed(2)}/trade over ${row.tradeCount} trades → boost`;
    } else if (row.expectancy >= strongNegativeThreshold) {
      newWeight = oldWeight * 0.5;
      reason = `mildly -EV: expectancy=$${row.expectancy.toFixed(2)}/trade → halve`;
    } else {
      newWeight = 0;
      reason = `strongly -EV: expectancy=$${row.expectancy.toFixed(2)}/trade (< $${strongNegativeThreshold}) → zero out`;
    }

    const rounded = Math.round(newWeight);
    suggestions.push({
      weightKey,
      signal: row.signal,
      oldWeight,
      newWeight: rounded,
      delta: rounded - oldWeight,
      expectancy: row.expectancy,
      tradeCount: row.tradeCount,
      reason,
    });
  }

  // Sort by |delta| descending — most impactful changes first.
  suggestions.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  // Weight keys the caller supplied that had no attribution data.
  const untouchedKeys = Object.keys(currentWeights).filter(
    (k) => !touchedKeys.has(k)
  );

  return {
    suggestions,
    unmappedSignals: Array.from(new Set(unmappedSignals)),
    untouchedKeys,
  };
}
