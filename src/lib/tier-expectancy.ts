// Per-recommendation-tier trade statistics.
//
// The composite score at entry (BacktestTrade.scoreAtEntry) buckets into
// STRONG BUY / BUY / HOLD / SELL / STRONG SELL via RECOMMENDATION_THRESHOLDS.
// This module groups a completed backtest's trades by that bucket and
// computes observed expectancy + win-rate per tier — the numbers that
// let a user see "STRONG BUY has historically been -$47/trade over 53
// trades" inline next to the recommendation on the trade card.
//
// Motivation: Phase 15c's iteration loop confirmed the technical-only
// strategy has a genuinely-negative expectancy on the STRONG BUY tier
// (~-$47/trade). Without surfacing that number to the user, the app
// silently recommends trades whose historical average outcome is a loss.
// This lets the user curate the recommendations against real data.
//
// Pure module: no I/O, no clock, no DB.

import type { BacktestTrade } from "./backtest";
import { RECOMMENDATION_THRESHOLDS } from "./config";

export type RecommendationTier =
  | "STRONG_BUY"
  | "BUY"
  | "HOLD"
  | "SELL"
  | "STRONG_SELL";

export interface TierStats {
  /** Trades in this tier. May be zero for tiers the backtest never entered (e.g. shorts). */
  tradeCount: number;
  /** wins / tradeCount. NaN when tradeCount is zero — caller decides how to render. */
  winRate: number;
  /** avgWin × winRate − |avgLoss| × lossRate. Signed dollars/trade. */
  expectancy: number;
  /** Mean P&L across winners subset ($). Zero when no winners. */
  avgWin: number;
  /** Mean P&L across losers subset (negative $). Zero when no losers. */
  avgLoss: number;
  /** Sum of P&L across the tier ($). */
  totalPL: number;
}

export type TierExpectancy = Record<RecommendationTier, TierStats>;

/**
 * Bucket a score using RECOMMENDATION_THRESHOLDS. Kept as its own
 * function so the boundary logic matches analyzeStock exactly — see
 * src/lib/analysis.ts:366 for the reference implementation.
 */
export function scoreToTier(score: number): RecommendationTier {
  if (score >= RECOMMENDATION_THRESHOLDS.strongBuy) return "STRONG_BUY";
  if (score >= RECOMMENDATION_THRESHOLDS.buy) return "BUY";
  if (score > RECOMMENDATION_THRESHOLDS.sell) return "HOLD";
  if (score > RECOMMENDATION_THRESHOLDS.strongSell) return "SELL";
  return "STRONG_SELL";
}

function emptyStats(): TierStats {
  return {
    tradeCount: 0,
    winRate: NaN,
    expectancy: 0,
    avgWin: 0,
    avgLoss: 0,
    totalPL: 0,
  };
}

function statsForTrades(trades: BacktestTrade[]): TierStats {
  if (trades.length === 0) return emptyStats();
  const wins = trades.filter((t) => t.pl > 0);
  const losses = trades.filter((t) => t.pl < 0);
  const tradeCount = trades.length;
  const totalPL = trades.reduce((s, t) => s + t.pl, 0);
  const winRate = wins.length / tradeCount;
  const lossRate = losses.length / tradeCount;
  const avgWin =
    wins.length > 0 ? wins.reduce((s, t) => s + t.pl, 0) / wins.length : 0;
  const avgLoss =
    losses.length > 0
      ? losses.reduce((s, t) => s + t.pl, 0) / losses.length
      : 0;
  const expectancy = winRate * avgWin - lossRate * Math.abs(avgLoss);
  return { tradeCount, winRate, expectancy, avgWin, avgLoss, totalPL };
}

/**
 * Group a completed backtest's trades by recommendation tier (from
 * scoreAtEntry) and compute per-tier stats.
 *
 * Every tier appears in the returned map — even ones with zero trades.
 * That way UI code can conditionally render a "no data" affordance
 * without a separate presence check per tier.
 */
export function groupTradesByTier(trades: BacktestTrade[]): TierExpectancy {
  const groups: Record<RecommendationTier, BacktestTrade[]> = {
    STRONG_BUY: [],
    BUY: [],
    HOLD: [],
    SELL: [],
    STRONG_SELL: [],
  };
  for (const t of trades) {
    groups[scoreToTier(t.scoreAtEntry)].push(t);
  }
  return {
    STRONG_BUY: statsForTrades(groups.STRONG_BUY),
    BUY: statsForTrades(groups.BUY),
    HOLD: statsForTrades(groups.HOLD),
    SELL: statsForTrades(groups.SELL),
    STRONG_SELL: statsForTrades(groups.STRONG_SELL),
  };
}
