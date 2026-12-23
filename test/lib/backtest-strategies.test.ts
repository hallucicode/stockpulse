import { describe, it, expect } from "vitest";
import {
  getStrategy,
  isAboveLongTrend,
  isStrategyId,
  trailingAverageClose,
} from "@/lib/backtest-strategies";
import type { HistoricalBar } from "@/types";

/** `count` daily bars; close moves by `dailyPct` percent per day. */
function trend(count: number, dailyPct: number, volume = 5_000_000) {
  return Array.from({ length: count }, (_, i): HistoricalBar => {
    const close = 100 * (1 + dailyPct / 100) ** i;
    return {
      date: new Date(Date.UTC(2024, 0, 1 + i)).toISOString(),
      open: close,
      high: close * 1.01,
      low: close * 0.99,
      close,
      volume,
    };
  });
}

const evaluate = (bars: HistoricalBar[], barIdx = bars.length - 1) =>
  getStrategy("momentum").evaluate({ symbol: "AAA", bars, barIdx, filters: {} });

describe("isStrategyId", () => {
  it("accepts known ids only", () => {
    expect(isStrategyId("signals")).toBe(true);
    expect(isStrategyId("momentum")).toBe(true);
    for (const bad of ["other", "toString", 3, null, undefined]) {
      expect(isStrategyId(bad)).toBe(false);
    }
  });
});

describe("trend helpers", () => {
  it("averages the trailing closes, or returns null with too few bars", () => {
    const bars = trend(3, 0).map((b, i) => ({ ...b, close: 10 * (i + 1) }));
    expect(trailingAverageClose(bars, 2, 2)).toBe(25);
    expect(trailingAverageClose(bars, 2, 4)).toBeNull();
  });

  it("is above trend when rising, below when falling, false without data", () => {
    expect(isAboveLongTrend(trend(250, 0.2), 249)).toBe(true);
    expect(isAboveLongTrend(trend(250, -0.2), 249)).toBe(false);
    expect(isAboveLongTrend(trend(100, 0.2), 99)).toBe(false);
  });
});

describe("momentum strategy", () => {
  it("scores by the past-year gain excluding the latest month", () => {
    const bars = trend(300, 0.2);
    const setup = evaluate(bars);
    const gain = (bars[299 - 21].close / bars[299 - 252].close - 1) * 100;
    expect(setup?.scoreAtEntry).toBeCloseTo(gain, 6);
    expect(setup?.signalsAtEntry).toEqual(["12-Month Momentum"]);
  });

  it("uses a stop of 3 × ATR below the close and no profit target", () => {
    const bars = trend(300, 0.2);
    const setup = evaluate(bars);
    const close = bars[299].close;
    // Each day's range is about 2% of price, so 3 × ATR is about 6%.
    expect(setup!.stopPrice / close).toBeGreaterThan(0.93);
    expect(setup!.stopPrice / close).toBeLessThan(0.95);
    expect(setup?.targetPrice).toBe(Infinity);
  });

  it("rejects falling stocks and stocks without a year of history", () => {
    expect(evaluate(trend(300, -0.1))).toBeNull();
    expect(evaluate(trend(252, 0.2))).toBeNull();
  });

  it("rejects a past winner that has dropped below its long-term average", () => {
    const bars = trend(300, 0.2).map((b, i) =>
      i > 285 ? { ...b, close: b.close * 0.5 } : b
    );
    expect(evaluate(bars)).toBeNull();
  });

  it("rejects names the quality gate vetoes", () => {
    expect(evaluate(trend(300, 0.2, 10))).toBeNull();
  });

  it("rejects a stock so volatile that the stop would be below zero", () => {
    const bars = trend(300, 0.2).map((b) => ({ ...b, high: b.close * 2 }));
    expect(evaluate(bars)).toBeNull();
  });

  it("ignores bars after the signal day", () => {
    const bars = trend(320, 0.2);
    const changed = bars.map((b, i) => (i > 299 ? { ...b, close: 1 } : b));
    expect(evaluate(changed, 299)).toEqual(evaluate(bars, 299));
  });
});
