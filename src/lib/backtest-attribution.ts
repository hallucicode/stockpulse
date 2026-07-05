// Phase 15c — per-signal attribution.
//
// For a completed backtest, break down the trade set by signal type
// (the labels captured in `BacktestTrade.signalsAtEntry`) and compute
// per-signal statistics. This is the diagnostic that answers the
// question "which of my signals are actually pulling their weight?".
//
// A trade can have multiple signals active at entry (e.g. RSI oversold
// + MACD bullish cross + insider cluster). Each active signal gets
// **credit for the full trade outcome**. That's the standard attribution
// approach — it doesn't try to sub-allocate the P&L across signals
// (that would need a factor model / regression). Instead each signal's
// stats reflect "how did trades that fired this signal perform on
// average?". Then the tuner adjusts weights accordingly.
//
// Pure module: no I/O, no clock, no DB.

import type { BacktestTrade } from "./backtest";

export interface SignalAttribution {
  /** Label from BacktestTrade.signalsAtEntry (e.g. "RSI Oversold"). */
  signal: string;
  /** Number of trades where this signal fired at entry. */
  tradeCount: number;
  /** Trades where pl > 0 divided by tradeCount. */
  winRate: number;
  /** Mean P&L across all trades with this signal ($). */
  avgPL: number;
  /** Sum of P&L across all trades with this signal ($). */
  totalPL: number;
  /** avgWin × winRate − |avgLoss| × lossRate. */
  expectancy: number;
  /** Mean P&L across the winners subset ($). */
  avgWin: number;
  /** Mean P&L across the losers subset (negative $). */
  avgLoss: number;
}

/**
 * Compute per-signal attribution across a trade set.
 *
 * Returns one row per unique signal label observed in
 * `signalsAtEntry`, sorted by descending expectancy. Rows for signals
 * that never fired are omitted (no zero-count noise).
 */
export function computePerSignalAttribution(
  trades: BacktestTrade[]
): SignalAttribution[] {
  // Group trades by each signal label they carry.
  const bySignal = new Map<string, BacktestTrade[]>();
  for (const trade of trades) {
    for (const signal of trade.signalsAtEntry) {
      const list = bySignal.get(signal);
      if (list) {
        list.push(trade);
      } else {
        bySignal.set(signal, [trade]);
      }
    }
  }

  const attribution: SignalAttribution[] = [];
  for (const [signal, tradesForSignal] of bySignal.entries()) {
    const wins = tradesForSignal.filter((t) => t.pl > 0);
    const losses = tradesForSignal.filter((t) => t.pl < 0);
    const tradeCount = tradesForSignal.length;
    const totalPL = tradesForSignal.reduce((s, t) => s + t.pl, 0);
    const avgPL = totalPL / tradeCount;
    const winRate = wins.length / tradeCount;
    const lossRate = losses.length / tradeCount;
    const avgWin =
      wins.length > 0 ? wins.reduce((s, t) => s + t.pl, 0) / wins.length : 0;
    const avgLoss =
      losses.length > 0
        ? losses.reduce((s, t) => s + t.pl, 0) / losses.length
        : 0;
    const expectancy = winRate * avgWin - lossRate * Math.abs(avgLoss);
    attribution.push({
      signal,
      tradeCount,
      winRate,
      avgPL,
      totalPL,
      expectancy,
      avgWin,
      avgLoss,
    });
  }

  // Sort by expectancy descending — best signals first.
  attribution.sort((a, b) => b.expectancy - a.expectancy);
  return attribution;
}
