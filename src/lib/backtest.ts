// Phase 15b — walk-forward simulator.
//
// The daily rules live in trading-simulator.ts, shared with paper trading.
// For each trading day D in [startDate, endDate]:
//   1. Fill the orders queued on the previous day at D's OPEN, sized
//      from the previous close's total equity.
//   2. Check every open position, including the ones just filled,
//      against D's bar for stop / target exits.
//   3. After the close, analyse every tradable symbol on bars[..D] (no
//      lookahead) and queue the best-scoring candidates for D+1, up to
//      the number of free slots.
//   4. Record an equity-curve point.
//
// At end-of-window: close all still-open positions at their last known
// close (exitReason = "end_of_window"). Return the full result.
//
// Pure-ish: takes pre-loaded bars per symbol so the DB / Yahoo
// dependencies stay in the caller (API route or test). No I/O, no
// clock reads.
//
// Which stocks to buy comes from a strategy (backtest-strategies.ts).
//
// **What the "signals" strategy measures**: technical-only signals from analyzeStock
// (RSI / Bollinger / MACD / momentum / risk packet). Catalysts,
// insider clusters, regime adjustment, options-IV — none of those
// feed into the backtest because their source data isn't yet
// reconstructable point-in-time. Those land in Phase 15.x augments.

import type { HistoricalBar } from "@/types";
import {
  DEFAULT_STRATEGY,
  type BacktestFilters,
  type StrategyId,
} from "./backtest-strategies";
import { BACKTEST_CONFIG } from "./config";
import { log } from "./logger";
import {
  BENCHMARK_SYMBOL,
  closePosition,
  createSimulator,
  isTradableSymbol,
  portfolioEquity,
  type ClosedTrade,
  type Portfolio,
} from "./trading-simulator";

export { BENCHMARK_SYMBOL, isTradableSymbol };
export type { BacktestFilters, StrategyId };
export type BacktestTrade = ClosedTrade;

export interface BacktestParams {
  symbols: string[];
  /** Inclusive ISO date (YYYY-MM-DD) — bars on or after this date trade. */
  startDate: string;
  /** Inclusive ISO date — bars up to and including this date trade. */
  endDate: string;
  startingCapital: number;
  filters?: BacktestFilters;
  /** Defaults to the live scanner's signals. */
  strategy?: StrategyId;
}

export interface EquityPoint {
  date: string;
  cash: number;
  positionValue: number;
  equity: number;
  openPositions: number;
}

export interface BacktestSummary {
  symbolsConsidered: number;
  symbolsWithEnoughHistory: number;
  tradesCount: number;
  winningTrades: number;
  losingTrades: number;
  startingCapital: number;
  endingCapital: number;
  totalReturn: number;
  totalReturnPct: number;
  cashRemaining: number;
  /**
   * SPY's price change over the same window in %, or null without SPY
   * data. A positive return below this one lost to simply holding an
   * index fund.
   */
  benchmarkReturnPct: number | null;
}

export interface BacktestResult {
  params: BacktestParams;
  trades: BacktestTrade[];
  equityCurve: EquityPoint[];
  summary: BacktestSummary;
}

export interface BacktestProgressEvent {
  kind: "progress";
  day: number; // 1-indexed
  totalDays: number;
  date: string;
  equity: number;
  openPositions: number;
  tradesClosed: number;
}

export interface RunBacktestOptions {
  /** Fired after every trading day. Throws inside are swallowed. */
  onProgress?: (event: BacktestProgressEvent) => void | Promise<void>;
}

/**
 * Determine the trading-date union across all symbols, restricted to
 * [startDate, endDate]. Returns sorted unique ISO YYYY-MM-DD strings.
 */
function collectTradingDates(
  barsBySymbol: Record<string, HistoricalBar[]>,
  startDate: string,
  endDate: string
): string[] {
  const dates = new Set<string>();
  for (const bars of Object.values(barsBySymbol)) {
    for (const b of bars) {
      // HistoricalBar.date is ISO; slice to YYYY-MM-DD for comparison.
      const d = b.date.slice(0, 10);
      if (d >= startDate && d <= endDate) dates.add(d);
    }
  }
  return Array.from(dates).sort();
}

/** Benchmark price change across the window in %, or null without data. */
function benchmarkReturnPct(
  bars: HistoricalBar[],
  startDate: string,
  endDate: string
): number | null {
  const inWindow = bars.filter((b) => {
    const date = b.date.slice(0, 10);
    return date >= startDate && date <= endDate;
  });
  if (inWindow.length < 2) return null;
  return (inWindow[inWindow.length - 1].close / inWindow[0].close - 1) * 100;
}

/**
 * Run a walk-forward backtest.
 *
 * Inputs:
 *   - `params`: symbols, date range, starting capital.
 *   - `barsBySymbol`: pre-loaded HistoricalBar[] for each symbol.
 *     Caller is responsible for the DB read; this function is pure
 *     over the input bar set.
 *   - `options.onProgress`: optional per-day callback.
 *
 * Returns: BacktestResult with trades, equity curve, summary.
 */
export async function runBacktest(
  params: BacktestParams,
  barsBySymbol: Record<string, HistoricalBar[]>,
  options: RunBacktestOptions = {}
): Promise<BacktestResult> {
  const { startDate, endDate, startingCapital, filters = {} } = params;
  const symbols = params.symbols.filter(isTradableSymbol);
  const bars: Record<string, HistoricalBar[]> = {};
  for (const symbol of symbols) bars[symbol] = barsBySymbol[symbol] ?? [];
  const tradingDates = collectTradingDates(bars, startDate, endDate);
  const benchmarkBars = barsBySymbol[BENCHMARK_SYMBOL] ?? [];

  const portfolio: Portfolio = {
    cash: startingCapital,
    positions: new Map(),
    trades: [],
  };
  const simulator = createSimulator({
    symbols,
    bars: { ...bars, [BENCHMARK_SYMBOL]: benchmarkBars },
    strategy: params.strategy ?? DEFAULT_STRATEGY,
    filters,
    portfolio,
  });
  const equityCurve: EquityPoint[] = [];

  for (let dayIdx = 0; dayIdx < tradingDates.length; dayIdx++) {
    const date = tradingDates[dayIdx];
    simulator.tradeDay(date);
    if (dayIdx < tradingDates.length - 1) simulator.planOrders(date);

    const equity = portfolioEquity(portfolio);
    equityCurve.push({
      date,
      cash: portfolio.cash,
      positionValue: equity - portfolio.cash,
      equity,
      openPositions: portfolio.positions.size,
    });
    await reportProgress(options.onProgress, {
      kind: "progress",
      day: dayIdx + 1,
      totalDays: tradingDates.length,
      date,
      equity,
      openPositions: portfolio.positions.size,
      tradesClosed: portfolio.trades.length,
    });
  }

  // End-of-window: close any still-open positions at their last close.
  const lastDate = tradingDates[tradingDates.length - 1];
  for (const pos of Array.from(portfolio.positions.values())) {
    closePosition(portfolio, pos, lastDate, pos.lastClose, "end_of_window");
  }

  return {
    params,
    trades: portfolio.trades,
    equityCurve,
    summary: summarise(
      params,
      bars,
      portfolio,
      benchmarkReturnPct(benchmarkBars, startDate, endDate)
    ),
  };
}

/** Fire the caller's progress callback; its failures never stop a run. */
async function reportProgress(
  onProgress: RunBacktestOptions["onProgress"],
  event: BacktestProgressEvent
): Promise<void> {
  if (!onProgress) return;
  try {
    await onProgress(event);
  } catch (err) {
    log.warn("backtest", "onProgress.callback.failure", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

function summarise(
  params: BacktestParams,
  bars: Record<string, HistoricalBar[]>,
  { cash, trades }: Portfolio,
  benchmark: number | null
): BacktestSummary {
  const { symbols, startingCapital } = params;
  return {
    symbolsConsidered: symbols.length,
    symbolsWithEnoughHistory: Object.values(bars).filter(
      (b) => b.length >= BACKTEST_CONFIG.warmupBars
    ).length,
    tradesCount: trades.length,
    winningTrades: trades.filter((t) => t.pl > 0).length,
    losingTrades: trades.filter((t) => t.pl < 0).length,
    startingCapital,
    endingCapital: cash,
    totalReturn: cash - startingCapital,
    totalReturnPct: ((cash - startingCapital) / startingCapital) * 100,
    cashRemaining: cash,
    benchmarkReturnPct: benchmark,
  };
}
