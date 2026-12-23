// Phase 16 — paper trading, pure part.
//
// Decides which trading days are ready to process and keeps positions
// correct across stock splits. The trading rules themselves live in
// trading-simulator.ts, shared with the backtest.
//
// Pure module: the caller passes `now`. No I/O, no DB.

import type { HistoricalBar } from "@/types";
import { PAPER_TRADING_CONFIG } from "./config";
import type { OpenPosition, QueuedOrder } from "./trading-simulator";

const MS_PER_DAY = 86_400_000;

/** Date and minutes since midnight in New York, where US stocks trade. */
function newYorkClock(now: Date): { date: string; minutes: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value])
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

const hasPrices = (b: HistoricalBar) =>
  b.open > 0 && b.high > 0 && b.low > 0 && b.close > 0;

/** Is this day too recent to give up on prices that haven't arrived? */
export function isWorthWaitingFor(date: string, now: Date): boolean {
  return daysSince(date, now) <= PAPER_TRADING_CONFIG.maxWaitDays;
}

/**
 * Trading days that are finished and not processed yet, oldest first.
 *
 * Today's bar exists while the market is open but keeps changing, so it
 * only counts once the market has closed. On a fresh account (`after` is
 * null) only the latest finished day is returned: paper trading starts
 * now and never invents a past.
 *
 * Pass the bars unfiltered. The provider sometimes lists a finished day
 * with empty prices and fills them in later; the list stops before such a
 * day, because continuing past it would lose that day for good.
 */
export function sessionsToProcess(
  benchmarkBars: HistoricalBar[],
  after: string | null,
  now: Date
): string[] {
  const clock = newYorkClock(now);
  const finished = benchmarkBars
    .map((b) => ({ date: b.date.slice(0, 10), priced: hasPrices(b) }))
    .filter(
      ({ date }) =>
        date < clock.date ||
        (date === clock.date &&
          clock.minutes >= PAPER_TRADING_CONFIG.sessionFinalMinutes)
    );
  const pricedDates = (days: typeof finished) =>
    days.filter((d) => d.priced).map((d) => d.date);
  if (after === null) return pricedDates(finished).slice(-1);

  const pending = finished.filter((d) => d.date > after);
  const gap = pending.findIndex(
    (d) => !d.priced && isWorthWaitingFor(d.date, now)
  );
  return pricedDates(gap === -1 ? pending : pending.slice(0, gap));
}

/** Drop unusable bars: missing prices arrive as 0 from the data source. */
export function usableBars(bars: HistoricalBar[]): HistoricalBar[] {
  return bars.filter(hasPrices);
}

/**
 * How much a symbol's past prices were rescaled since we stored them.
 *
 * After a 2-for-1 split the provider halves all earlier prices. Our stored
 * price is still the old one, so the ratio comes out as 0.5. Returns 1
 * when nothing changed or when the day is missing.
 */
function rescaleFactor(
  bars: HistoricalBar[] | undefined,
  date: string,
  storedClose: number
): number {
  const bar = bars?.find((b) => b.date.slice(0, 10) === date);
  if (!bar || storedClose <= 0) return 1;
  const factor = bar.close / storedClose;
  const changed = Math.abs(factor - 1) > PAPER_TRADING_CONFIG.splitTolerance;
  return changed ? factor : 1;
}

/** Restate a holding in post-split prices and shares; its value is unchanged. */
export function adjustPositionForSplit(
  pos: OpenPosition,
  bars: HistoricalBar[] | undefined,
  lastSession: string
): OpenPosition {
  const factor = rescaleFactor(bars, lastSession, pos.lastClose);
  if (factor === 1) return pos;
  return {
    ...pos,
    entryPrice: pos.entryPrice * factor,
    stopPrice: pos.stopPrice * factor,
    targetPrice: pos.targetPrice * factor,
    lastClose: pos.lastClose * factor,
    shares: pos.shares / factor,
  };
}

export function adjustOrderForSplit(
  order: QueuedOrder,
  bars: HistoricalBar[] | undefined,
  lastSession: string
): QueuedOrder {
  const factor = rescaleFactor(bars, lastSession, order.signalClose);
  if (factor === 1) return order;
  return {
    ...order,
    stopPrice: order.stopPrice * factor,
    targetPrice: order.targetPrice * factor,
    signalClose: order.signalClose * factor,
  };
}

/** Whole days from a YYYY-MM-DD date to `now`. */
export function daysSince(date: string, now: Date): number {
  return Math.floor((now.getTime() - Date.parse(date)) / MS_PER_DAY);
}

/** Was this day's result written long after the day itself? */
export function isLate(date: string, recordedAt: Date): boolean {
  return daysSince(date, recordedAt) > PAPER_TRADING_CONFIG.lateAfterDays;
}
