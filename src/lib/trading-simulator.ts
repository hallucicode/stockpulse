// Trading simulator — one trading day at a time.
//
// Holds the rules shared by the backtest (backtest.ts, replays the past)
// and paper trading (paper-trading-source.ts, follows the present). Both
// call the same code, so paper results can be compared with a backtest
// without wondering whether the rules differ.
//
// Each day: fill yesterday's orders at the open, check stops, targets and
// the holding limit, then plan orders for the next open.
//
// Pure: works on pre-loaded bars. No I/O, no clock.

import type { HistoricalBar } from "@/types";
import {
  computeAvgDollarVolume,
  computeSpread,
  simulateMarketBuyFill,
  simulateStopTargetExit,
  type BacktestBar,
} from "./backtest-execution";
import {
  getStrategy,
  isAboveLongTrend,
  type BacktestFilters,
  type StrategyId,
} from "./backtest-strategies";
import { BACKTEST_CONFIG } from "./config";
import { computePositionSize } from "./position-sizing";

/** The market benchmark, also used for the market-uptrend check. */
export const BENCHMARK_SYMBOL = "SPY";

export interface ClosedTrade {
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

export interface OpenPosition {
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
export interface QueuedOrder {
  symbol: string;
  stopPrice: number;
  targetPrice: number;
  signalsAtEntry: string[];
  scoreAtEntry: number;
  avgDollarVolume: number;
  /** Close on the signal day, for display and split adjustment. */
  signalClose: number;
}

/** Mutable portfolio state, owned by a single simulator. */
export interface Portfolio {
  cash: number;
  positions: Map<string, OpenPosition>;
  trades: ClosedTrade[];
}

/**
 * Indexes (^GSPC), futures (ES=F) and currencies (EURUSD=X) share the
 * watchlist but are not shares anyone can buy, and they trade on Sundays,
 * which would otherwise add non-trading days to the simulation.
 */
export function isTradableSymbol(symbol: string): boolean {
  return !/[\^=]/.test(symbol);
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
export function buildDateIndex(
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
export function portfolioEquity(portfolio: Portfolio): number {
  let equity = portfolio.cash;
  for (const pos of portfolio.positions.values()) {
    equity += pos.lastClose * pos.shares;
  }
  return equity;
}

export function closePosition(
  portfolio: Portfolio,
  pos: OpenPosition,
  exitDate: string,
  exitPrice: number,
  exitReason: ClosedTrade["exitReason"]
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

/** Best score first; ties go to the more liquid name, then by symbol. */
function byPriority(a: QueuedOrder, b: QueuedOrder): number {
  return (
    b.scoreAtEntry - a.scoreAtEntry ||
    b.avgDollarVolume - a.avgDollarVolume ||
    a.symbol.localeCompare(b.symbol)
  );
}

export interface SimulatorInput {
  /** Symbols the strategy may buy. */
  symbols: string[];
  /** Bars per symbol, oldest first, including BENCHMARK_SYMBOL. */
  bars: Record<string, HistoricalBar[]>;
  strategy: StrategyId;
  filters: BacktestFilters;
  portfolio: Portfolio;
  /** Orders planned on the previous day; empty for a fresh start. */
  orders?: QueuedOrder[];
  /** Extra per-day rule for what may be bought. Default: everything. */
  isEligible?: (symbol: string, date: string) => boolean;
}

export interface Simulator {
  /** Fill yesterday's orders and check exits for `date`. */
  tradeDay(date: string): void;
  /** Plan orders for the next open from what is known at `date`'s close. */
  planOrders(date: string): void;
  getOrders(): QueuedOrder[];
}

export function createSimulator(input: SimulatorInput): Simulator {
  const { symbols, bars, filters, portfolio, isEligible } = input;
  const strategy = getStrategy(input.strategy);
  const dateIndex = buildDateIndex(bars);
  const barIndexOn = (symbol: string, date: string) =>
    dateIndex.get(symbol)?.get(date);
  let orders = input.orders ?? [];

  const benchmarkBars = bars[BENCHMARK_SYMBOL] ?? [];
  if (strategy.requiresMarketUptrend && benchmarkBars.length === 0) {
    throw new Error(
      `This strategy needs ${BENCHMARK_SYMBOL} price history. Backfill it on /historical first.`
    );
  }
  const marketAllowsEntries = (date: string): boolean => {
    if (!strategy.requiresMarketUptrend) return true;
    const barIdx = barIndexOn(BENCHMARK_SYMBOL, date);
    return barIdx !== undefined && isAboveLongTrend(benchmarkBars, barIdx);
  };

  const fillOrders = (date: string): void => {
    // Sized from last night's equity: what the account was worth when
    // the order was placed. Sizing from free cash (the old behaviour)
    // shrank each position as more were opened.
    const equity = portfolioEquity(portfolio);
    for (const order of orders) {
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
    orders = [];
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

  const evaluate = (symbol: string, date: string): QueuedOrder | null => {
    const barIdx = barIndexOn(symbol, date);
    if (barIdx === undefined) return null;
    const avgDollarVolume = trailingDollarVolume(bars[symbol], barIdx);
    if (avgDollarVolume < (filters.minAvgDollarVolume ?? 0)) return null;
    const setup = strategy.evaluate({
      symbol,
      bars: bars[symbol],
      barIdx,
      filters,
    });
    const signalClose = bars[symbol][barIdx].close;
    return setup && { symbol, avgDollarVolume, signalClose, ...setup };
  };

  const planOrders = (date: string): void => {
    orders = [];
    const freeSlots =
      BACKTEST_CONFIG.maxOpenPositions - portfolio.positions.size;
    if (freeSlots <= 0 || !marketAllowsEntries(date)) return;
    orders = symbols
      .filter((symbol) => !portfolio.positions.has(symbol))
      .filter((symbol) => isEligible?.(symbol, date) ?? true)
      .map((symbol) => evaluate(symbol, date))
      .filter((order): order is QueuedOrder => order !== null)
      .sort(byPriority)
      .slice(0, freeSlots);
  };

  return {
    tradeDay(date) {
      fillOrders(date);
      checkExits(date);
    },
    planOrders,
    getOrders: () => orders,
  };
}
