// Entry strategies the backtest can simulate.
//
// The simulator (backtest.ts) owns fills, exits, sizing and accounting.
// A strategy only answers one question: given what was known at D's
// close, should we order this symbol for tomorrow, how does it rank
// against other candidates, and where is the stop? That keeps every
// strategy on identical execution rules, so their results compare.
//
// Pure module: no I/O, no clock, no DB.

import type { Analysis, HistoricalBar } from "@/types";
import { analyzeStock } from "./analysis";
import { BACKTEST_CONFIG, MOMENTUM_STRATEGY_CONFIG } from "./config";

/**
 * Filter knobs to constrain which signals turn into trades. All optional;
 * omitted = no filter at that dimension.
 */
export interface BacktestFilters {
  /** Signals strategy only: enter when compositeScore ≥ this. */
  minScore?: number;
  /**
   * Only consider symbols whose trailing avg dollar volume, measured on
   * the signal day, is ≥ this. Filters out illiquid names where the
   * modelled spread destroys any edge.
   */
  minAvgDollarVolume?: number;
  /** Signals strategy only: enter when the risk packet's R:R ≥ this. */
  minRiskReward?: number;
}

export type StrategyId = "signals" | "momentum";
export const DEFAULT_STRATEGY: StrategyId = "signals";

export interface StrategyInput {
  symbol: string;
  /** The symbol's full history. Read nothing beyond `barIdx`. */
  bars: HistoricalBar[];
  /** Index of the signal day D. */
  barIdx: number;
  filters: BacktestFilters;
}

export interface EntrySetup {
  stopPrice: number;
  /** Infinity when the strategy has no profit target. */
  targetPrice: number;
  signalsAtEntry: string[];
  /** The strategy's ranking score; the highest gets the free slots. */
  scoreAtEntry: number;
}

export interface EntryStrategy {
  /** Sell at the close after this many trading days; null = no limit. */
  maxHoldDays: number | null;
  /** When true, only enter while the S&P 500 is above its long average. */
  requiresMarketUptrend: boolean;
  evaluate(input: StrategyInput): EntrySetup | null;
}

const BUY_RECS = new Set<Analysis["recommendation"]>(["BUY", "STRONG BUY"]);

/**
 * Tolerance for the reward:risk filter. The target is derived as exactly
 * 3× risk, but recomputing the ratio in floating point can give 2.9999…,
 * which would drop valid setups at random when the filter is set to 3.
 */
const RISK_REWARD_EPSILON = 1e-6;

function analyseUpTo({ symbol, bars, barIdx }: StrategyInput): Analysis {
  const from = Math.max(0, barIdx + 1 - BACKTEST_CONFIG.analysisLookbackBars);
  return analyzeStock(symbol, bars.slice(from, barIdx + 1));
}

/** The live scanner's composite score: buy BUY / STRONG BUY names. */
const signalsStrategy: EntryStrategy = {
  maxHoldDays: null,
  requiresMarketUptrend: false,
  evaluate(input) {
    const { filters } = input;
    if (input.barIdx + 1 < BACKTEST_CONFIG.warmupBars) return null;
    const analysis = analyseUpTo(input);
    const { risk, compositeScore } = analysis;
    if (!BUY_RECS.has(analysis.recommendation)) return null;
    // The live scanner hides vetoed names, so they can't be traded here.
    if (analysis.qualityVeto) return null;
    if (!risk || risk.stop <= 0 || risk.target <= risk.entry) return null;
    if (compositeScore < (filters.minScore ?? -Infinity)) return null;
    const minRiskReward = filters.minRiskReward ?? -Infinity;
    if (risk.riskReward < minRiskReward - RISK_REWARD_EPSILON) return null;
    return {
      stopPrice: risk.stop,
      targetPrice: risk.target,
      signalsAtEntry: analysis.signals.map((s) => s.label),
      scoreAtEntry: compositeScore,
    };
  },
};

/** Average close of the `period` bars ending at `barIdx`; null if too few. */
export function trailingAverageClose(
  bars: HistoricalBar[],
  barIdx: number,
  period: number
): number | null {
  if (barIdx + 1 < period) return null;
  let sum = 0;
  for (let i = barIdx + 1 - period; i <= barIdx; i++) sum += bars[i].close;
  return sum / period;
}

/** Is the bar's close above its long-term average? False without data. */
export function isAboveLongTrend(
  bars: HistoricalBar[],
  barIdx: number
): boolean {
  const average = trailingAverageClose(
    bars,
    barIdx,
    MOMENTUM_STRATEGY_CONFIG.trendBars
  );
  return average !== null && bars[barIdx].close > average;
}

/**
 * 12-month momentum: buy the stocks that rose most over the past year,
 * skipping the latest month because short-term moves tend to reverse
 * (Jegadeesh & Titman, 1993). Requires an uptrend in both the stock and
 * the market, uses a wide volatility stop and no profit target, and
 * sells after a fixed holding period.
 */
const momentumStrategy: EntryStrategy = {
  maxHoldDays: MOMENTUM_STRATEGY_CONFIG.maxHoldDays,
  requiresMarketUptrend: true,
  evaluate(input) {
    const { bars, barIdx } = input;
    const { lookbackBars, skipBars, atrStopMultiple } =
      MOMENTUM_STRATEGY_CONFIG;
    if (barIdx < lookbackBars) return null;
    const pastYear =
      bars[barIdx - skipBars].close / bars[barIdx - lookbackBars].close - 1;
    if (!(pastYear > 0) || !isAboveLongTrend(bars, barIdx)) return null;

    const analysis = analyseUpTo(input);
    if (analysis.qualityVeto || !analysis.risk) return null;
    const stopPrice = analysis.price - atrStopMultiple * analysis.risk.atr;
    if (stopPrice <= 0 || stopPrice >= analysis.price) return null;
    return {
      stopPrice,
      targetPrice: Infinity,
      signalsAtEntry: ["12-Month Momentum"],
      scoreAtEntry: pastYear * 100,
    };
  },
};

const STRATEGIES: Record<StrategyId, EntryStrategy> = {
  signals: signalsStrategy,
  momentum: momentumStrategy,
};

export function isStrategyId(value: unknown): value is StrategyId {
  return typeof value === "string" && Object.hasOwn(STRATEGIES, value);
}

export function getStrategy(id: StrategyId): EntryStrategy {
  return STRATEGIES[id];
}
