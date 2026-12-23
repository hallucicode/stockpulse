// Phase 15b — walk-forward simulator.
//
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
  computeAvgDollarVolume,
  computeSpread,
  simulateMarketBuyFill,
  simulateStopTargetExit,
  type BacktestBar,
} from "./backtest-execution";
import {
  DEFAULT_STRATEGY,
  getStrategy,
  isAboveLongTrend,
  type BacktestFilters,
  type EntryStrategy,
  type StrategyId,
} from "./backtest-strategies";
import { BACKTEST_CONFIG } from "./config";
import { computePositionSize } from "./position-sizing";
import { log } from "./logger";

export type { BacktestFilters, StrategyId };

/** The market benchmark, also used for the market-uptrend check. */
export const BENCHMARK_SYMBOL = "SPY";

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

export interface BacktestTrade {
  symbol: string;
  entryDate: string;
  entryPrice: number;
  exitDate: string;
  exitPrice: number;
  shares: number;
  exitReason: "stop" | "target" | "time_exit" | "end_of_window";
  pl: number;
  plPct: number;
  /** Technical signal labels active at entry (Analysis.signals). */
  signalsAtEntry: string[];
  /**
   * The strategy's ranking score at entry: the composite score
   * (-100..+100) for signals, or the past-year gain in % for momentum.
   */
  scoreAtEntry: number;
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

interface OpenPosition {
  symbol: string;
  entryDate: string;
  entryPrice: number;
  shares: number;
  stopPrice: number;
  targetPrice: number;
  signalsAtEntry: string[];
  scoreAtEntry: number;
  /** Most recent close seen; values the position on days without a bar. */
  lastClose: number;
  /** Trading days with a bar since entry (0 on the entry day). */
  daysHeld: number;
}

/** An order decided after D's close, to be filled at D+1's open. */
interface QueuedEntry {
  symbol: string;
  stopPrice: number;
  targetPrice: number;
  signalsAtEntry: string[];
  scoreAtEntry: number;
  avgDollarVolume: number;
}

/** Mutable portfolio state, owned by a single runBacktest call. */
interface Portfolio {
  cash: number;
  positions: Map<string, OpenPosition>;
  trades: BacktestTrade[];
}

/**
 * Indexes (^GSPC), futures (ES=F) and currencies (EURUSD=X) share the
 * watchlist but are not shares anyone can buy, and they trade on Sundays,
 * which would otherwise add non-trading days to the simulation.
 */
export function isTradableSymbol(symbol: string): boolean {
  return !/[\^=]/.test(symbol);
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

/** Convert a HistoricalBar to the execution-model's BacktestBar shape. */
function toBacktestBar(b: HistoricalBar): BacktestBar {
  return {
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: b.volume,
  };
}

/**
 * Build an index for each symbol: dateString → bar-array index. Lets
 * the inner loop do O(1) "is symbol tradable on day D" lookups.
 */
function buildDateIndex(
  barsBySymbol: Record<string, HistoricalBar[]>
): Map<string, Map<string, number>> {
  const index = new Map<string, Map<string, number>>();
  for (const [symbol, bars] of Object.entries(barsBySymbol)) {
    const inner = new Map<string, number>();
    bars.forEach((b, i) => {
      inner.set(b.date.slice(0, 10), i);
    });
    index.set(symbol, inner);
  }
  return index;
}

/** Trailing average dollar volume for the window ending at `barIdx`. */
function trailingDollarVolume(bars: HistoricalBar[], barIdx: number): number {
  const lookback = BACKTEST_CONFIG.avgVolumeLookbackBars;
  const window = bars.slice(Math.max(0, barIdx - lookback + 1), barIdx + 1);
  return computeAvgDollarVolume(window.map(toBacktestBar), lookback);
}

/** Total account value: cash plus every position at its last close. */
function portfolioEquity(portfolio: Portfolio): number {
  let equity = portfolio.cash;
  for (const pos of portfolio.positions.values()) {
    equity += pos.lastClose * pos.shares;
  }
  return equity;
}

function closePosition(
  portfolio: Portfolio,
  pos: OpenPosition,
  exitDate: string,
  exitPrice: number,
  exitReason: BacktestTrade["exitReason"]
): void {
  portfolio.cash += exitPrice * pos.shares;
  portfolio.trades.push({
    symbol: pos.symbol,
    entryDate: pos.entryDate,
    entryPrice: pos.entryPrice,
    exitDate,
    exitPrice,
    shares: pos.shares,
    exitReason,
    pl: (exitPrice - pos.entryPrice) * pos.shares,
    plPct: ((exitPrice - pos.entryPrice) / pos.entryPrice) * 100,
    signalsAtEntry: pos.signalsAtEntry,
    scoreAtEntry: pos.scoreAtEntry,
  });
  portfolio.positions.delete(pos.symbol);
}

/** The order for tomorrow if the strategy wants this symbol, else null. */
function evaluateCandidate(
  strategy: EntryStrategy,
  symbol: string,
  bars: HistoricalBar[],
  barIdx: number,
  filters: BacktestFilters
): QueuedEntry | null {
  const avgDollarVolume = trailingDollarVolume(bars, barIdx);
  if (avgDollarVolume < (filters.minAvgDollarVolume ?? 0)) return null;
  const setup = strategy.evaluate({ symbol, bars, barIdx, filters });
  return setup && { symbol, avgDollarVolume, ...setup };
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

/** Best score first; ties go to the more liquid name, then by symbol. */
function byPriority(a: QueuedEntry, b: QueuedEntry): number {
  return (
    b.scoreAtEntry - a.scoreAtEntry ||
    b.avgDollarVolume - a.avgDollarVolume ||
    a.symbol.localeCompare(b.symbol)
  );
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
  const dateIndex = buildDateIndex(bars);
  const tradingDates = collectTradingDates(bars, startDate, endDate);
  const barIndexOn = (symbol: string, date: string) =>
    dateIndex.get(symbol)?.get(date);

  const strategy = getStrategy(params.strategy ?? DEFAULT_STRATEGY);
  const benchmarkBars = barsBySymbol[BENCHMARK_SYMBOL] ?? [];
  const benchmarkIndex = buildDateIndex({ [BENCHMARK_SYMBOL]: benchmarkBars });
  if (strategy.requiresMarketUptrend && benchmarkBars.length === 0) {
    throw new Error(
      `This strategy needs ${BENCHMARK_SYMBOL} price history. Backfill it on /historical first.`
    );
  }
  const marketAllowsEntries = (date: string): boolean => {
    if (!strategy.requiresMarketUptrend) return true;
    const barIdx = benchmarkIndex.get(BENCHMARK_SYMBOL)?.get(date);
    return barIdx !== undefined && isAboveLongTrend(benchmarkBars, barIdx);
  };

  const portfolio: Portfolio = {
    cash: startingCapital,
    positions: new Map(),
    trades: [],
  };
  const equityCurve: EquityPoint[] = [];
  let queue: QueuedEntry[] = [];

  const fillQueuedEntries = (date: string): void => {
    // Sized from last night's equity: what the account was worth when
    // the order was placed. Sizing from free cash (the old behaviour)
    // shrank each position as more were opened.
    const equity = portfolioEquity(portfolio);
    for (const order of queue) {
      const barIdx = barIndexOn(order.symbol, date);
      if (barIdx === undefined) continue; // halted: a missed open is a missed trade
      const bar = bars[order.symbol][barIdx];
      // Yesterday's volume: today's is unknown at the open.
      const spreadPct = computeSpread(order.avgDollarVolume);
      const fillPrice = simulateMarketBuyFill({
        bar: toBacktestBar(bar),
        spreadPct,
      });
      // Dead-thesis guard: stop and target come from D's close, so an
      // overnight gap past either one invalidates the setup.
      if (fillPrice >= order.targetPrice || fillPrice <= order.stopPrice) {
        continue;
      }
      const size = computePositionSize({
        portfolioValueUsd: equity,
        entry: fillPrice,
        stop: order.stopPrice,
      });
      if (!size || size.dollarValue > portfolio.cash) continue;
      portfolio.cash -= size.dollarValue;
      portfolio.positions.set(order.symbol, {
        symbol: order.symbol,
        entryDate: date,
        entryPrice: fillPrice,
        shares: size.shares,
        stopPrice: order.stopPrice,
        targetPrice: order.targetPrice,
        signalsAtEntry: order.signalsAtEntry,
        scoreAtEntry: order.scoreAtEntry,
        lastClose: fillPrice,
        daysHeld: 0,
      });
    }
    queue = [];
  };

  const checkExits = (date: string): void => {
    // Includes positions filled at today's open: from the open onwards
    // the whole of today's range comes after the entry, so a stop
    // touched today is a real loss.
    for (const pos of Array.from(portfolio.positions.values())) {
      const barIdx = barIndexOn(pos.symbol, date);
      if (barIdx === undefined) continue; // no bar today (halt/delisting)
      const bar = bars[pos.symbol][barIdx];
      const spreadPct = computeSpread(
        trailingDollarVolume(bars[pos.symbol], barIdx)
      );
      const exit = simulateStopTargetExit({
        bar: toBacktestBar(bar),
        stopPrice: pos.stopPrice,
        targetPrice: pos.targetPrice,
        spreadPct,
      });
      if (exit.reason && exit.price !== null) {
        closePosition(portfolio, pos, date, exit.price, exit.reason);
        continue;
      }
      if (strategy.maxHoldDays !== null && pos.daysHeld >= strategy.maxHoldDays) {
        const price = bar.close * (1 - spreadPct / 2);
        closePosition(portfolio, pos, date, price, "time_exit");
        continue;
      }
      pos.lastClose = bar.close;
      pos.daysHeld += 1;
    }
  };

  const queueCandidates = (date: string): void => {
    const freeSlots =
      BACKTEST_CONFIG.maxOpenPositions - portfolio.positions.size;
    if (freeSlots <= 0 || !marketAllowsEntries(date)) return;
    const candidates: QueuedEntry[] = [];
    for (const symbol of symbols) {
      if (portfolio.positions.has(symbol)) continue;
      const barIdx = barIndexOn(symbol, date);
      if (barIdx === undefined) continue;
      const order = evaluateCandidate(
        strategy,
        symbol,
        bars[symbol],
        barIdx,
        filters
      );
      if (order) candidates.push(order);
    }
    queue = candidates.sort(byPriority).slice(0, freeSlots);
  };

  for (let dayIdx = 0; dayIdx < tradingDates.length; dayIdx++) {
    const date = tradingDates[dayIdx];
    fillQueuedEntries(date);
    checkExits(date);
    if (dayIdx < tradingDates.length - 1) queueCandidates(date);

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
