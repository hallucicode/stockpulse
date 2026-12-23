// Phase 16 — paper trading, edge part: prices in, database out.
//
// `advancePaperTrading` runs hourly. When a trading day has finished it
// downloads prices, runs the shared simulator for that day, and saves the
// result in one transaction. If the app was switched off it catches up
// day by day, using only what was known on each of those days.

import type { PaperTrade, Prisma } from "@prisma/client";
import type { HistoricalBar } from "@/types";
import { sleep } from "./throttle";
import { PAPER_TRADING_CONFIG as CFG } from "./config";
import { db } from "./db";
import { log } from "./logger";
import { getHistory } from "./market-data";
import {
  adjustOrderForSplit,
  adjustPositionForSplit,
  daysSince,
  isLate,
  isWorthWaitingFor,
  sessionsToProcess,
  usableBars,
} from "./paper-trading";
import {
  BENCHMARK_SYMBOL,
  buildDateIndex,
  createSimulator,
  isTradableSymbol,
  portfolioEquity,
  type ClosedTrade,
  type OpenPosition,
  type Portfolio,
  type QueuedOrder,
} from "./trading-simulator";

/** The strategy being paper traded. */
export const PAPER_STRATEGY = "momentum" as const;

type Bars = Record<string, HistoricalBar[]>;

export type AdvanceOutcome =
  | "not-started"
  | "already-running"
  | "up-to-date"
  | "waiting-for-prices"
  | "advanced";

// Saves a pointless second download. It is not what keeps the data correct:
// Next.js can load this module twice (cron and API route), so two runs may
// still overlap. The unique (strategy, date) key then rejects the second
// one's whole transaction.
let running = false;

/** Open the paper account. Returns false when it already exists. */
export async function startPaperTrading(): Promise<boolean> {
  const existing = await db.paperAccount.findUnique({
    where: { strategy: PAPER_STRATEGY },
  });
  if (existing) return false;
  await db.paperAccount.create({
    data: {
      strategy: PAPER_STRATEGY,
      startingCapital: CFG.startingCapital,
      cash: CFG.startingCapital,
    },
  });
  log.info("paper-trading", "account.started", {
    strategy: PAPER_STRATEGY,
    startingCapital: CFG.startingCapital,
  });
  return true;
}

/** Process every finished trading day that hasn't been processed yet. */
export async function advancePaperTrading(
  now: Date = new Date()
): Promise<AdvanceOutcome> {
  if (running) return "already-running";
  running = true;
  try {
    return await advance(now);
  } finally {
    running = false;
  }
}

async function advance(now: Date): Promise<AdvanceOutcome> {
  const account = await db.paperAccount.findUnique({
    where: { strategy: PAPER_STRATEGY },
  });
  if (!account) return "not-started";

  const { lastSession } = account;
  const historyDays =
    CFG.historyDays + (lastSession ? daysSince(lastSession, now) : 0);
  const rawBenchmark = await getHistory(BENCHMARK_SYMBOL, historyDays);
  const sessions = sessionsToProcess(rawBenchmark, lastSession, now);
  if (sessions.length === 0) return "up-to-date";

  const openTrades = await db.paperTrade.findMany({
    where: { strategy: PAPER_STRATEGY, status: "open" },
  });
  const watchlist = await db.watchlistStock.findMany({
    select: { symbol: true, addedAt: true },
  });
  const candidates = watchlist.filter((w) => isTradableSymbol(w.symbol));
  const symbols = candidates.map((c) => c.symbol);
  const bars = await downloadBars(
    [...symbols, ...openTrades.map((t) => t.symbol)],
    historyDays
  );
  const benchmark = usableBars(rawBenchmark);
  bars[BENCHMARK_SYMBOL] = benchmark;
  const dateIndex = buildDateIndex(bars);

  const portfolio: Portfolio = {
    cash: account.cash,
    positions: new Map(
      openTrades.map((t) => {
        const pos = toPosition(t);
        const adjusted = lastSession
          ? adjustPositionForSplit(pos, bars[t.symbol], lastSession)
          : pos;
        return [t.symbol, adjusted];
      })
    ),
    trades: [],
  };
  const orders = parseOrders(account.ordersJson).map((o) =>
    lastSession ? adjustOrderForSplit(o, bars[o.symbol], lastSession) : o
  );
  // A stock added to the watchlist in March must not be bought in
  // February while catching up: it was often added because it had risen.
  const addedOn = new Map(
    candidates.map((c) => [c.symbol, c.addedAt.toISOString().slice(0, 10)])
  );
  const simulator = createSimulator({
    symbols,
    bars,
    strategy: PAPER_STRATEGY,
    filters: { minAvgDollarVolume: CFG.minAvgDollarVolume },
    portfolio,
    orders,
    isEligible: (symbol, date) => (addedOn.get(symbol) ?? date) <= date,
  });

  let outcome: AdvanceOutcome = "waiting-for-prices";
  for (const date of sessions) {
    const hasBar = (s: string) => dateIndex.get(s)?.has(date) ?? false;
    const held = Array.from(portfolio.positions.keys());
    if (!isDayPriced(date, hasBar, symbols, held, now)) break;
    portfolio.trades = [];
    simulator.tradeDay(date);
    simulator.planOrders(date);
    const benchmarkClose =
      benchmark.find((b) => b.date.slice(0, 10) === date)?.close ?? 0;
    await saveSession(date, portfolio, simulator.getOrders(), benchmarkClose);
    log.info("paper-trading", "session.done", {
      date,
      equity: portfolioEquity(portfolio),
      openPositions: portfolio.positions.size,
      closed: portfolio.trades.length,
      planned: simulator.getOrders().length,
    });
    outcome = "advanced";
  }
  return outcome;
}

async function downloadBars(symbols: string[], days: number): Promise<Bars> {
  const unique = Array.from(new Set(symbols));
  const bars: Bars = {};
  for (let i = 0; i < unique.length; i += CFG.batchSize) {
    if (i > 0) await sleep(CFG.batchDelayMs);
    const batch = unique.slice(i, i + CFG.batchSize);
    // getHistory logs its own failures and returns [].
    const results = await Promise.all(batch.map((s) => getHistory(s, days)));
    batch.forEach((symbol, j) => {
      bars[symbol] = usableBars(results[j]);
    });
  }
  return bars;
}

/**
 * Do we have this day's prices for nearly every candidate, and for every
 * stock we hold? Ranking a partial download would pick the wrong stocks,
 * and a missing holding would skip its stop check.
 */
function isDayPriced(
  date: string,
  hasBar: (symbol: string) => boolean,
  candidates: string[],
  held: string[],
  now: Date
): boolean {
  const priced = candidates.filter(hasBar).length;
  if (priced < candidates.length * CFG.minCoverage) {
    const total = candidates.length;
    log.warn("paper-trading", "prices.incomplete", { date, priced, total });
    return false;
  }
  const missing = held.filter((symbol) => !hasBar(symbol));
  if (missing.length > 0 && isWorthWaitingFor(date, now)) {
    log.warn("paper-trading", "prices.missing-holdings", { date, missing });
    return false;
  }
  return true;
}

function toPosition(t: PaperTrade): OpenPosition {
  return {
    symbol: t.symbol,
    entryDate: t.entryDate,
    entryPrice: t.entryPrice,
    shares: t.shares,
    stopPrice: t.stopPrice,
    targetPrice: t.targetPrice ?? Infinity,
    signalsAtEntry: JSON.parse(t.signalsJson) as string[],
    scoreAtEntry: t.scoreAtEntry,
    lastClose: t.lastClose,
    daysHeld: t.daysHeld,
  };
}

/** JSON has no Infinity: "no profit target" is stored as null. */
function parseOrders(json: string): QueuedOrder[] {
  const stored = JSON.parse(json) as (Omit<QueuedOrder, "targetPrice"> & {
    targetPrice: number | null;
  })[];
  return stored.map((o) => ({ ...o, targetPrice: o.targetPrice ?? Infinity }));
}

/** Save one day's complete outcome, or nothing at all. */
async function saveSession(
  date: string,
  portfolio: Portfolio,
  orders: QueuedOrder[],
  benchmarkClose: number
): Promise<void> {
  const strategy = PAPER_STRATEGY;
  const equity = portfolioEquity(portfolio);
  await db.$transaction([
    ...Array.from(portfolio.positions.values()).map(saveOpenPosition),
    ...portfolio.trades.map(saveClosedTrade),
    db.paperEquityPoint.create({
      data: {
        strategy,
        date,
        cash: portfolio.cash,
        equity,
        openPositions: portfolio.positions.size,
        benchmarkClose,
      },
    }),
    db.paperAccount.update({
      where: { strategy },
      data: {
        cash: portfolio.cash,
        lastSession: date,
        ordersJson: JSON.stringify(orders),
      },
    }),
  ]);
}

function saveOpenPosition(pos: OpenPosition) {
  const key = {
    strategy: PAPER_STRATEGY,
    symbol: pos.symbol,
    entryDate: pos.entryDate,
  };
  const current = {
    entryPrice: pos.entryPrice,
    shares: pos.shares,
    stopPrice: pos.stopPrice,
    targetPrice: Number.isFinite(pos.targetPrice) ? pos.targetPrice : null,
    daysHeld: pos.daysHeld,
    lastClose: pos.lastClose,
  };
  return db.paperTrade.upsert({
    where: { strategy_symbol_entryDate: key },
    create: {
      ...key,
      ...current,
      status: "open",
      signalsJson: JSON.stringify(pos.signalsAtEntry),
      scoreAtEntry: pos.scoreAtEntry,
    },
    update: current,
  });
}

function saveClosedTrade(trade: ClosedTrade) {
  const key = {
    strategy: PAPER_STRATEGY,
    symbol: trade.symbol,
    entryDate: trade.entryDate,
  };
  const outcome = {
    status: "closed",
    entryPrice: trade.entryPrice,
    shares: trade.shares,
    lastClose: trade.exitPrice,
    exitDate: trade.exitDate,
    exitPrice: trade.exitPrice,
    exitReason: trade.exitReason,
    pl: trade.pl,
  } satisfies Prisma.PaperTradeUpdateInput;
  return db.paperTrade.upsert({
    where: { strategy_symbol_entryDate: key },
    // Bought and stopped out on the same day: there is no open row yet,
    // and the exit price is where the stop was hit.
    create: {
      ...key,
      ...outcome,
      stopPrice: trade.exitPrice,
      signalsJson: JSON.stringify(trade.signalsAtEntry),
      scoreAtEntry: trade.scoreAtEntry,
      daysHeld: 0,
    },
    update: outcome,
  });
}

export interface PaperOverview {
  startedAt: string;
  startingCapital: number;
  /** Last trading day included; null while the first plan is prepared. */
  lastSession: string | null;
  equity: number;
  returnPct: number;
  /** S&P 500 (SPY) price change over the same days; null before two days. */
  benchmarkReturnPct: number | null;
  /** Days whose result was written late because the app was off. */
  lateSessions: number;
  orders: { symbol: string; signalClose: number; pastYearGainPct: number }[];
  open: {
    symbol: string;
    entryDate: string;
    entryPrice: number;
    shares: number;
    lastClose: number;
    stopPrice: number;
    pl: number;
  }[];
  closed: {
    symbol: string;
    entryDate: string;
    entryPrice: number;
    exitDate: string;
    exitPrice: number;
    exitReason: string;
    pl: number;
  }[];
  equityCurve: { date: string; equity: number }[];
}

/** Everything the /paper page shows, or null when not started. */
export async function getPaperOverview(): Promise<PaperOverview | null> {
  const where = { strategy: PAPER_STRATEGY };
  const account = await db.paperAccount.findUnique({ where });
  if (!account) return null;
  const [points, trades] = await Promise.all([
    db.paperEquityPoint.findMany({ where, orderBy: { date: "asc" } }),
    db.paperTrade.findMany({ where, orderBy: { entryDate: "desc" } }),
  ]);
  const last = points[points.length - 1];
  const equity = last?.equity ?? account.startingCapital;
  return {
    startedAt: account.createdAt.toISOString(),
    startingCapital: account.startingCapital,
    lastSession: account.lastSession,
    equity,
    returnPct: (equity / account.startingCapital - 1) * 100,
    benchmarkReturnPct:
      points.length > 1
        ? (last.benchmarkClose / points[0].benchmarkClose - 1) * 100
        : null,
    lateSessions: points.filter((p) => isLate(p.date, p.recordedAt)).length,
    orders: parseOrders(account.ordersJson).map((o) => ({
      symbol: o.symbol,
      signalClose: o.signalClose,
      pastYearGainPct: o.scoreAtEntry,
    })),
    open: trades
      .filter((t) => t.status === "open")
      .map((t) => ({
        symbol: t.symbol,
        entryDate: t.entryDate,
        entryPrice: t.entryPrice,
        shares: t.shares,
        lastClose: t.lastClose,
        stopPrice: t.stopPrice,
        pl: (t.lastClose - t.entryPrice) * t.shares,
      })),
    closed: trades.flatMap((t) =>
      t.exitDate !== null && t.exitPrice !== null
        ? [
            {
              symbol: t.symbol,
              entryDate: t.entryDate,
              entryPrice: t.entryPrice,
              exitDate: t.exitDate,
              exitPrice: t.exitPrice,
              exitReason: t.exitReason ?? "",
              pl: t.pl ?? 0,
            },
          ]
        : []
    ),
    equityCurve: points.map((p) => ({ date: p.date, equity: p.equity })),
  };
}
