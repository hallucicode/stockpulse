import { describe, it, expect } from "vitest";
import {
  adjustOrderForSplit,
  adjustPositionForSplit,
  isLate,
  sessionsToProcess,
  usableBars,
} from "@/lib/paper-trading";
import type { OpenPosition, QueuedOrder } from "@/lib/trading-simulator";

const bar = (date: string, close = 100) => ({
  date,
  open: close,
  high: close,
  low: close,
  close,
  volume: 1,
});
const WEEK = ["2026-01-05", "2026-01-06", "2026-01-07"].map((d) => bar(d));

describe("sessionsToProcess", () => {
  it("leaves out today until the New York market has closed", () => {
    // 20:00 UTC = 15:00 in New York (winter): the market is still open.
    const open = new Date("2026-01-07T20:00:00Z");
    expect(sessionsToProcess(WEEK, "2026-01-05", open)).toEqual(["2026-01-06"]);
    const closed = new Date("2026-01-07T21:45:00Z");
    expect(sessionsToProcess(WEEK, "2026-01-05", closed)).toEqual([
      "2026-01-06",
      "2026-01-07",
    ]);
  });

  it("follows New York summer time", () => {
    const july = [bar("2026-07-01")];
    // 20:45 UTC = 16:45 in New York in summer, 15:45 in winter.
    const at = new Date("2026-07-01T20:45:00Z");
    expect(sessionsToProcess(july, "2026-06-30", at)).toEqual(["2026-07-01"]);
  });

  it("starts a new account at the latest finished day, not in the past", () => {
    const later = new Date("2026-01-09T12:00:00Z");
    expect(sessionsToProcess(WEEK, null, later)).toEqual(["2026-01-07"]);
  });

  it("waits for a day whose prices haven't arrived, then gives up on it", () => {
    const empty = { ...bar("2026-01-06"), open: 0, high: 0, low: 0, close: 0 };
    const bars = [WEEK[0], empty, WEEK[2]];
    const soon = new Date("2026-01-08T12:00:00Z");
    expect(sessionsToProcess(bars, "2026-01-02", soon)).toEqual(["2026-01-05"]);
    expect(sessionsToProcess(bars, "2026-01-05", soon)).toEqual([]);
    // A new account starts at the latest day that does have prices.
    expect(sessionsToProcess(bars.slice(0, 2), null, soon)).toEqual([
      "2026-01-05",
    ]);
    const muchLater = new Date("2026-01-14T12:00:00Z");
    expect(sessionsToProcess(bars, "2026-01-05", muchLater)).toEqual([
      "2026-01-07",
    ]);
  });

  it("returns nothing when everything is processed", () => {
    const later = new Date("2026-01-09T12:00:00Z");
    expect(sessionsToProcess(WEEK, "2026-01-07", later)).toEqual([]);
  });
});

describe("usableBars", () => {
  it("drops bars with missing prices, which arrive as 0", () => {
    const bars = [bar("2026-01-05"), { ...bar("2026-01-06"), open: 0 }];
    expect(usableBars(bars)).toEqual([bars[0]]);
  });
});

describe("stock splits", () => {
  const pos: OpenPosition = {
    symbol: "AAA",
    entryDate: "2026-01-02",
    entryPrice: 90,
    shares: 10,
    stopPrice: 80,
    targetPrice: Infinity,
    signalsAtEntry: [],
    scoreAtEntry: 50,
    lastClose: 100,
    daysHeld: 2,
  };
  const order: QueuedOrder = {
    symbol: "AAA",
    stopPrice: 80,
    targetPrice: 130,
    signalsAtEntry: [],
    scoreAtEntry: 50,
    avgDollarVolume: 1e8,
    signalClose: 100,
  };

  it("restates a holding after a 2-for-1 split without changing its value", () => {
    const after = adjustPositionForSplit(
      pos,
      [bar("2026-01-05", 50)],
      "2026-01-05"
    );
    expect(after).toMatchObject({
      shares: 20,
      entryPrice: 45,
      stopPrice: 40,
      lastClose: 50,
      targetPrice: Infinity,
    });
    expect(after.shares * after.lastClose).toBe(pos.shares * pos.lastClose);
  });

  it("restates a planned order", () => {
    const after = adjustOrderForSplit(
      order,
      [bar("2026-01-05", 50)],
      "2026-01-05"
    );
    expect(after).toMatchObject({
      stopPrice: 40,
      targetPrice: 65,
      signalClose: 50,
    });
  });

  it("changes nothing for tiny corrections or missing prices", () => {
    const tiny = [bar("2026-01-05", 100.5)];
    expect(adjustPositionForSplit(pos, tiny, "2026-01-05")).toBe(pos);
    expect(adjustPositionForSplit(pos, undefined, "2026-01-05")).toBe(pos);
    expect(adjustOrderForSplit(order, [], "2026-01-05")).toBe(order);
  });
});

describe("isLate", () => {
  it("allows a weekend but flags results written much later", () => {
    const friday = "2026-01-02";
    expect(isLate(friday, new Date("2026-01-05T08:00:00Z"))).toBe(false);
    expect(isLate(friday, new Date("2026-01-20T08:00:00Z"))).toBe(true);
  });
});
