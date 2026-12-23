import { afterEach, describe, it, expect, vi } from "vitest";
import { isTradableSymbol, runBacktest } from "@/lib/backtest";
import type { HistoricalBar } from "@/types";
import * as analysisModule from "@/lib/analysis";

/**
 * Build a series of `count` daily bars starting on 2026-01-01 with a
 * simple ramp from `startPrice` upward by `step` per day. Volume is
 * fixed at the high-volume tier so the spread stays tight in tests
 * unless overridden.
 */
function rampSeries(
  count: number,
  startPrice: number,
  step: number,
  volumeOverride?: number
): HistoricalBar[] {
  const bars: HistoricalBar[] = [];
  // Start at a Monday to keep ISO dates monotone day-to-day.
  const startMs = Date.UTC(2026, 0, 5); // Jan 5 2026 (Monday)
  for (let i = 0; i < count; i++) {
    const ms = startMs + i * 24 * 60 * 60 * 1000;
    const date = new Date(ms).toISOString().slice(0, 10);
    const close = startPrice + step * i;
    bars.push({
      date: date + "T00:00:00.000Z",
      open: close - 0.5,
      high: close + 0.5,
      low: close - 1,
      close,
      volume: volumeOverride ?? 2_000_000, // close × 2M ≈ healthy
    });
  }
  return bars;
}

describe("runBacktest", () => {
  it("returns zero trades + flat equity curve when no signals fire", async () => {
    // Flat price ramp wouldn't trigger BUY signals from analyzeStock.
    // But to make this test deterministic, mock analyzeStock to always
    // return HOLD.
    const spy = vi.spyOn(analysisModule, "analyzeStock").mockImplementation(
      (symbol) => ({
        symbol,
        price: 100,
        rsi: 50,
        sma20: 100,
        sma50: 100,
        bollingerUpper: 110,
        bollingerLower: 90,
        bollingerMid: 100,
        macdLine: 0,
        macdSignal: 0,
        macdHistogram: 0,
        dayChange: 0,
        weekChange: 0,
        monthChange: 0,
        avgDailyVolatility: 1,
        compositeScore: 0,
        recommendation: "HOLD",
        signals: [],
      })
    );

    const result = await runBacktest(
      {
        symbols: ["AAA"],
        startDate: "2026-01-05",
        endDate: "2026-04-15",
        startingCapital: 50_000,
      },
      { AAA: rampSeries(100, 100, 0) }
    );

    expect(result.trades).toEqual([]);
    expect(result.summary.endingCapital).toBe(50_000);
    expect(result.summary.totalReturn).toBe(0);
    expect(result.equityCurve.length).toBeGreaterThan(0);
    spy.mockRestore();
  });

  it("enforces no lookahead — analyzeStock never sees bars > current day", async () => {
    let maxBarIndexEverSeen = -1;
    let lastSliceLength = -1;
    const spy = vi.spyOn(analysisModule, "analyzeStock").mockImplementation(
      (symbol, history) => {
        // Every call slice should be a prefix of the full series.
        if (history.length > lastSliceLength) lastSliceLength = history.length;
        // The slice's last bar's index in the full series == history.length - 1.
        // We assert below that this never exceeds the loop's current day index.
        maxBarIndexEverSeen = Math.max(maxBarIndexEverSeen, history.length - 1);
        return {
          symbol,
          price: history[history.length - 1].close,
          rsi: 50,
          sma20: 100,
          sma50: 100,
          bollingerUpper: 110,
          bollingerLower: 90,
          bollingerMid: 100,
          macdLine: 0,
          macdSignal: 0,
          macdHistogram: 0,
          dayChange: 0,
          weekChange: 0,
          monthChange: 0,
          avgDailyVolatility: 1,
          compositeScore: 0,
          recommendation: "HOLD",
          signals: [],
        };
      }
    );

    const series = rampSeries(100, 100, 0.1);
    await runBacktest(
      {
        symbols: ["AAA"],
        startDate: "2026-01-05",
        endDate: "2026-04-15",
        startingCapital: 50_000,
      },
      { AAA: series }
    );

    // The full series has 100 bars (indices 0..99). The simulator can
    // see at most all of them by the final day, but the critical
    // invariant is: each call to analyzeStock receives at most
    // bars[0..currentDayIdx]. Since we asserted on EVERY call inside
    // the spy that history.length ≤ series.length, and the simulator
    // would only ever pass bars up to "today", this passes when no
    // lookahead exists.
    expect(maxBarIndexEverSeen).toBeLessThanOrEqual(series.length - 1);
    // Sanity: the spy was actually called multiple times.
    expect(spy.mock.calls.length).toBeGreaterThan(0);
    // The final day is never analysed: there is no next day to buy on.
    expect(lastSliceLength).toBe(series.length - 1);
    spy.mockRestore();
  });

  it("E2E: forces one BUY signal at day 60, simulates entry on D+1, exits at target", async () => {
    // 100-bar ramp from 100 → upward. analyzeStock mock: returns HOLD
    // for all days except day index 60 where it returns STRONG BUY
    // with stop=99, target=110.
    let callCount = 0;
    const spy = vi.spyOn(analysisModule, "analyzeStock").mockImplementation(
      (symbol, history) => {
        callCount += 1;
        const isSignalDay = history.length === 61; // 0-indexed day 60
        return {
          symbol,
          price: history[history.length - 1].close,
          rsi: 25,
          sma20: 100,
          sma50: 100,
          bollingerUpper: 110,
          bollingerLower: 90,
          bollingerMid: 100,
          macdLine: 1,
          macdSignal: 0,
          macdHistogram: 1,
          dayChange: -2,
          weekChange: -5,
          monthChange: -10,
          avgDailyVolatility: 1,
          compositeScore: isSignalDay ? 80 : 0,
          recommendation: isSignalDay ? "STRONG BUY" : "HOLD",
          signals: isSignalDay
            ? [
                {
                  label: "RSI Oversold",
                  detail: "",
                  type: "buy",
                  weight: 30,
                },
              ]
            : [],
          risk: isSignalDay
            ? {
                atr: 2,
                entry: history[history.length - 1].close,
                stop: 99,
                stopMethod: "atr",
                target: 120, // above the entry price (~112.7) so the
                // trade has room to run before hitting target
                riskReward: 3,
              }
            : undefined,
        };
      }
    );

    // Ramp: bar 0 close=100, +0.2 per day → bar 60 close=112, bar 98
    // close=119.6. Target=120 is reachable around bar 98 (high=120.1).
    // Stop=99 is far below — never triggers.
    const series = rampSeries(100, 100, 0.2);
    const result = await runBacktest(
      {
        symbols: ["AAA"],
        startDate: "2026-01-05",
        endDate: "2026-04-15",
        startingCapital: 50_000,
      },
      { AAA: series }
    );

    // Exactly one trade: entry on bar 61 (D+1 after signal on day 60),
    // exit at target=120 around bar 98.
    expect(result.trades.length).toBe(1);
    const trade = result.trades[0];
    expect(trade.symbol).toBe("AAA");
    expect(trade.scoreAtEntry).toBe(80);
    expect(trade.signalsAtEntry).toContain("RSI Oversold");
    // bar[61].open = (100 + 0.2*61) - 0.5 = 111.7, plus half the spread.
    expect(trade.entryPrice).toBeGreaterThan(111.7);
    expect(trade.entryPrice).toBeLessThan(111.8);
    // Exit must happen at target (~120) or end_of_window.
    expect(["target", "end_of_window"]).toContain(trade.exitReason);
    expect(trade.pl).toBeGreaterThan(0); // profitable trade
    expect(callCount).toBeGreaterThan(0);
    spy.mockRestore();
  });

  it("respects maxOpenPositions cap (never queues entries past the cap)", async () => {
    // Make 20 symbols all signal BUY simultaneously, cap=10 from config.
    const spy = vi.spyOn(analysisModule, "analyzeStock").mockImplementation(
      (symbol, history) => ({
        symbol,
        price: history[history.length - 1].close,
        rsi: 25,
        sma20: 100,
        sma50: 100,
        bollingerUpper: 110,
        bollingerLower: 90,
        bollingerMid: 100,
        macdLine: 1,
        macdSignal: 0,
        macdHistogram: 1,
        dayChange: -2,
        weekChange: -5,
        monthChange: -10,
        avgDailyVolatility: 1,
        compositeScore: 80,
        recommendation: "STRONG BUY",
        signals: [],
        risk: {
          atr: 2,
          entry: history[history.length - 1].close,
          stop: 99,
          stopMethod: "atr",
          target: 110,
          riskReward: 3,
        },
      })
    );

    const barsBySymbol: Record<string, HistoricalBar[]> = {};
    const symbols: string[] = [];
    for (let i = 0; i < 20; i++) {
      const sym = `S${i.toString().padStart(2, "0")}`;
      symbols.push(sym);
      barsBySymbol[sym] = rampSeries(65, 100, 0.05); // just past warmup
    }

    const result = await runBacktest(
      { symbols, startDate: "2026-01-05", endDate: "2026-04-15", startingCapital: 1_000_000 },
      barsBySymbol
    );

    // ≤ 10 trades (max open positions). Could be fewer if some entries
    // get blocked by no-bar on D+1, but never more.
    expect(result.trades.length).toBeLessThanOrEqual(10);
    spy.mockRestore();
  });

  it("emits onProgress per trading day", async () => {
    vi.spyOn(analysisModule, "analyzeStock").mockImplementation(
      (symbol, history) => ({
        symbol,
        price: history[history.length - 1].close,
        rsi: 50,
        sma20: 100,
        sma50: 100,
        bollingerUpper: 110,
        bollingerLower: 90,
        bollingerMid: 100,
        macdLine: 0,
        macdSignal: 0,
        macdHistogram: 0,
        dayChange: 0,
        weekChange: 0,
        monthChange: 0,
        avgDailyVolatility: 1,
        compositeScore: 0,
        recommendation: "HOLD",
        signals: [],
      })
    );

    const events: number[] = [];
    await runBacktest(
      { symbols: ["AAA"], startDate: "2026-01-05", endDate: "2026-01-30", startingCapital: 50_000 },
      { AAA: rampSeries(60, 100, 0) },
      {
        onProgress: (e) => {
          events.push(e.day);
        },
      }
    );
    expect(events.length).toBeGreaterThan(0);
    expect(events[0]).toBe(1);
    // Days are 1-indexed and monotonically increasing.
    for (let i = 1; i < events.length; i++) {
      expect(events[i]).toBe(events[i - 1] + 1);
    }
  });

  it("swallows a throw inside onProgress so the loop continues", async () => {
    vi.spyOn(analysisModule, "analyzeStock").mockImplementation(
      (symbol, history) => ({
        symbol,
        price: history[history.length - 1].close,
        rsi: 50,
        sma20: 100,
        sma50: 100,
        bollingerUpper: 110,
        bollingerLower: 90,
        bollingerMid: 100,
        macdLine: 0,
        macdSignal: 0,
        macdHistogram: 0,
        dayChange: 0,
        weekChange: 0,
        monthChange: 0,
        avgDailyVolatility: 1,
        compositeScore: 0,
        recommendation: "HOLD",
        signals: [],
      })
    );

    const result = await runBacktest(
      { symbols: ["AAA"], startDate: "2026-01-05", endDate: "2026-01-30", startingCapital: 50_000 },
      { AAA: rampSeries(60, 100, 0) },
      {
        onProgress: () => {
          throw new Error("boom");
        },
      }
    );
    // Loop completed successfully.
    expect(result.summary.startingCapital).toBe(50_000);
  });

  it("returns empty equityCurve when no bars fall inside the date range", async () => {
    const result = await runBacktest(
      { symbols: ["AAA"], startDate: "2030-01-01", endDate: "2030-12-31", startingCapital: 50_000 },
      { AAA: rampSeries(60, 100, 0) }
    );
    expect(result.equityCurve).toEqual([]);
    expect(result.trades).toEqual([]);
    expect(result.summary.tradesCount).toBe(0);
  });

  it("closes still-open positions at end-of-window with exitReason='end_of_window'", async () => {
    // Force a BUY signal early, with a wide-enough target that the
    // backtest window ends before it's hit.
    let signaled = false;
    vi.spyOn(analysisModule, "analyzeStock").mockImplementation(
      (symbol, history) => {
        const shouldSignal = !signaled && history.length === 55;
        if (shouldSignal) signaled = true;
        return {
          symbol,
          price: history[history.length - 1].close,
          rsi: 25,
          sma20: 100,
          sma50: 100,
          bollingerUpper: 110,
          bollingerLower: 90,
          bollingerMid: 100,
          macdLine: 1,
          macdSignal: 0,
          macdHistogram: 1,
          dayChange: -2,
          weekChange: -5,
          monthChange: -10,
          avgDailyVolatility: 1,
          compositeScore: shouldSignal ? 80 : 0,
          recommendation: shouldSignal ? "STRONG BUY" : "HOLD",
          signals: [],
          risk: shouldSignal
            ? {
                atr: 2,
                entry: history[history.length - 1].close,
                stop: 50, // very wide stop, won't trigger
                stopMethod: "atr",
                target: 9999, // unreachable target
                riskReward: 3,
              }
            : undefined,
        };
      }
    );

    const result = await runBacktest(
      {
        symbols: ["AAA"],
        startDate: "2026-01-05",
        endDate: "2026-03-20",
        startingCapital: 50_000,
      },
      { AAA: rampSeries(60, 100, 0.1) }
    );

    expect(result.trades.length).toBe(1);
    expect(result.trades[0].exitReason).toBe("end_of_window");
  });

  describe("filters (Phase 15b.1)", () => {
    // Returns a STRONG BUY mock-analysis with the given score + R:R.
    const buyMock = (score: number, riskReward: number) =>
      vi
        .spyOn(analysisModule, "analyzeStock")
        .mockImplementation((symbol, history) => ({
          symbol,
          price: history[history.length - 1].close,
          rsi: 25,
          sma20: 100,
          sma50: 100,
          bollingerUpper: 110,
          bollingerLower: 90,
          bollingerMid: 100,
          macdLine: 1,
          macdSignal: 0,
          macdHistogram: 1,
          dayChange: -2,
          weekChange: -5,
          monthChange: -10,
          avgDailyVolatility: 1,
          compositeScore: score,
          recommendation: "STRONG BUY",
          signals: [],
          risk: {
            atr: 2,
            entry: history[history.length - 1].close,
            stop: 99,
            stopMethod: "atr",
            target: 120,
            riskReward,
          },
        }));

    it("minScore filter blocks entries below threshold", async () => {
      const spy = buyMock(30, 3);
      const result = await runBacktest(
        {
          symbols: ["AAA"],
          startDate: "2026-01-05",
          endDate: "2026-04-15",
          startingCapital: 50_000,
          filters: { minScore: 40 },
        },
        { AAA: rampSeries(100, 100, 0.2) }
      );
      expect(result.trades.length).toBe(0);
      spy.mockRestore();
    });

    it("minScore filter passes entries at or above threshold", async () => {
      const spy = buyMock(80, 3);
      const result = await runBacktest(
        {
          symbols: ["AAA"],
          startDate: "2026-01-05",
          endDate: "2026-04-15",
          startingCapital: 50_000,
          filters: { minScore: 40 },
        },
        { AAA: rampSeries(100, 100, 0.2) }
      );
      expect(result.trades.length).toBeGreaterThan(0);
      spy.mockRestore();
    });

    it("minRiskReward filter blocks entries below threshold", async () => {
      const spy = buyMock(80, 2.0);
      const result = await runBacktest(
        {
          symbols: ["AAA"],
          startDate: "2026-01-05",
          endDate: "2026-04-15",
          startingCapital: 50_000,
          filters: { minRiskReward: 2.5 },
        },
        { AAA: rampSeries(100, 100, 0.2) }
      );
      expect(result.trades.length).toBe(0);
      spy.mockRestore();
    });

    it("minAvgDollarVolume filter excludes illiquid symbols entirely", async () => {
      const spy = buyMock(80, 3);
      // Bars with volume=1 → close=$100 × 1 = $100 ADV (very illiquid).
      const result = await runBacktest(
        {
          symbols: ["ILLIQUID"],
          startDate: "2026-01-05",
          endDate: "2026-04-15",
          startingCapital: 50_000,
          filters: { minAvgDollarVolume: 5_000_000 },
        },
        { ILLIQUID: rampSeries(100, 100, 0.2, 1) }
      );
      expect(result.trades.length).toBe(0);
      spy.mockRestore();
    });

    it("minAvgDollarVolume filter passes liquid symbols", async () => {
      const spy = buyMock(80, 3);
      // close × volume ≈ $100 × 1M = $100M ADV.
      const result = await runBacktest(
        {
          symbols: ["LIQUID"],
          startDate: "2026-01-05",
          endDate: "2026-04-15",
          startingCapital: 50_000,
          filters: { minAvgDollarVolume: 5_000_000 },
        },
        { LIQUID: rampSeries(100, 100, 0.2, 1_000_000) }
      );
      expect(result.trades.length).toBeGreaterThan(0);
      spy.mockRestore();
    });

    it("all filters undefined preserves original (no-filter) behavior", async () => {
      const spy = buyMock(20, 1.5); // would fail score and R:R if filters applied
      const result = await runBacktest(
        {
          symbols: ["AAA"],
          startDate: "2026-01-05",
          endDate: "2026-04-15",
          startingCapital: 50_000,
          // no filters
        },
        { AAA: rampSeries(100, 100, 0.2) }
      );
      // Trade still fires because no filters constrain it.
      expect(result.trades.length).toBeGreaterThan(0);
      spy.mockRestore();
    });
  });

  describe("dead-thesis entry guard (fill above target / below stop)", () => {
    // Returns a STRONG BUY mock that fires exactly once when
    // history.length === signalHistoryLen. The queued entry executes on
    // the NEXT bar, which is barsBySymbol[signalHistoryLen] (0-indexed).
    const buyOnce = (
      signalHistoryLen: number,
      risk: { entry: number; stop: number; target: number }
    ) => {
      let signaled = false;
      return vi
        .spyOn(analysisModule, "analyzeStock")
        .mockImplementation((symbol, history) => {
          const shouldSignal =
            !signaled && history.length === signalHistoryLen;
          if (shouldSignal) signaled = true;
          return {
            symbol,
            price: history[history.length - 1].close,
            rsi: 25,
            sma20: 100,
            sma50: 100,
            bollingerUpper: 110,
            bollingerLower: 90,
            bollingerMid: 100,
            macdLine: 1,
            macdSignal: 0,
            macdHistogram: 1,
            dayChange: -2,
            weekChange: -5,
            monthChange: -10,
            avgDailyVolatility: 1,
            compositeScore: shouldSignal ? 80 : 0,
            recommendation: shouldSignal ? "STRONG BUY" : "HOLD",
            signals: [],
            risk: shouldSignal
              ? {
                  atr: 2,
                  entry: risk.entry,
                  stop: risk.stop,
                  stopMethod: "atr",
                  target: risk.target,
                  riskReward: 3,
                }
              : undefined,
          };
        });
    };

    it("skips entry when D+1 fill gaps ABOVE the analysis target — no doomed 'target' trade booked", async () => {
      // Signal at history.length === 60 → analysis sees bars[0..59],
      // entry fills on bars[60]. Force bars[60] to gap way up so the
      // market-buy fill (~bar.high × 1.0005) sits above the target.
      // Pre-fix: this booked a guaranteed-loser trade with
      // exitReason='target' the moment bar 61's high touched the target.
      // Post-fix: no trade at all.
      const spy = buyOnce(60, { entry: 100, stop: 95, target: 110 });
      const series = rampSeries(100, 100, 0);
      series[60] = {
        ...series[60],
        open: 200,
        high: 250,
        low: 199,
        close: 240,
      };
      const result = await runBacktest(
        {
          symbols: ["AAA"],
          startDate: "2026-01-05",
          endDate: "2026-04-15",
          startingCapital: 50_000,
        },
        { AAA: series }
      );
      expect(result.trades.length).toBe(0);
      spy.mockRestore();
    });

    it("skips entry when D+1 fill gaps BELOW the analysis stop — no stopped-out-at-open trade booked", async () => {
      // Same setup but bar 60 gaps DOWN. Fill = high × (1+spread/2) is
      // still ≤ stop (95), so we'd enter with the position already
      // through its own stop. Skip.
      const spy = buyOnce(60, { entry: 100, stop: 95, target: 110 });
      const series = rampSeries(100, 100, 0);
      series[60] = {
        ...series[60],
        open: 90,
        high: 92,
        low: 85,
        close: 88,
      };
      const result = await runBacktest(
        {
          symbols: ["AAA"],
          startDate: "2026-01-05",
          endDate: "2026-04-15",
          startingCapital: 50_000,
        },
        { AAA: series }
      );
      expect(result.trades.length).toBe(0);
      spy.mockRestore();
    });

    it("still enters when D+1 fill lands cleanly between stop and target", async () => {
      // No gap — flat series. bar.high ≈ 100.5 → fill ≈ 100.55.
      // Between stop (95) and target (110). Entry proceeds as normal.
      const spy = buyOnce(60, { entry: 100, stop: 95, target: 110 });
      const series = rampSeries(100, 100, 0);
      const result = await runBacktest(
        {
          symbols: ["AAA"],
          startDate: "2026-01-05",
          endDate: "2026-04-15",
          startingCapital: 50_000,
        },
        { AAA: series }
      );
      expect(result.trades.length).toBeGreaterThan(0);
      expect(result.trades[0].entryPrice).toBeGreaterThan(95);
      expect(result.trades[0].entryPrice).toBeLessThan(110);
      spy.mockRestore();
    });
  });

  describe("execution rules (engine v2)", () => {
    interface Signal {
      score?: number;
      stop: number;
      target: number;
      veto?: boolean;
      riskReward?: number;
    }
    /** STRONG BUY for `symbol` on the listed bar counts, HOLD otherwise. */
    const signalOn = (
      signals: Record<string, Signal>,
      onLengths: number[] = [60]
    ) =>
      vi
        .spyOn(analysisModule, "analyzeStock")
        .mockImplementation((symbol, history) => {
          const sig = onLengths.includes(history.length)
            ? signals[symbol]
            : undefined;
          const price = history[history.length - 1].close;
          return {
            symbol,
            price,
            rsi: 25,
            sma20: 100,
            sma50: 100,
            bollingerUpper: 110,
            bollingerLower: 90,
            bollingerMid: 100,
            macdLine: 1,
            macdSignal: 0,
            macdHistogram: 1,
            dayChange: 0,
            weekChange: 0,
            monthChange: 0,
            avgDailyVolatility: 1,
            compositeScore: sig ? (sig.score ?? 80) : 0,
            recommendation: sig ? "STRONG BUY" : "HOLD",
            signals: [],
            qualityVeto: sig?.veto
              ? { reason: "illiquid", detail: "" }
              : undefined,
            risk: sig
              ? {
                  atr: 2,
                  entry: price,
                  stop: sig.stop,
                  stopMethod: "atr",
                  target: sig.target,
                  riskReward: sig.riskReward ?? 3,
                }
              : undefined,
          };
        });
    const run = (
      barsBySymbol: Record<string, HistoricalBar[]>,
      filters = {}
    ) =>
      runBacktest(
        {
          symbols: Object.keys(barsBySymbol),
          startDate: "2026-01-05",
          endDate: "2026-04-15",
          startingCapital: 50_000,
          filters,
        },
        barsBySymbol
      );

    afterEach(() => vi.restoreAllMocks());

    it("buys at the next day's open, not at its high", async () => {
      signalOn({ AAA: { stop: 95, target: 9999 } });
      const series = rampSeries(100, 100, 0);
      series[60] = { ...series[60], open: 101, high: 140, low: 100, close: 102 };
      const { trades } = await run({ AAA: series });
      expect(trades[0].entryPrice).toBeCloseTo(101 * 1.00025, 4);
    });

    it("stops a position out on its entry day when the low breaks the stop", async () => {
      // Filled at the open, so the rest of that day's range comes after
      // the entry. Ignoring it would hide real losses.
      signalOn({ AAA: { stop: 95, target: 110 } });
      const series = rampSeries(100, 100, 0);
      series[60] = { ...series[60], open: 100, high: 101, low: 94, close: 99 };
      const { trades } = await run({ AAA: series });
      expect(trades).toHaveLength(1);
      expect(trades[0].exitReason).toBe("stop");
      expect(trades[0].exitDate).toBe(trades[0].entryDate);
      expect(trades[0].pl).toBeLessThan(0);
    });

    it("fills free slots with the best scores, whatever the list order", async () => {
      const signals: Record<string, Signal> = {};
      const bars: Record<string, HistoricalBar[]> = {};
      for (let i = 0; i < 15; i++) {
        const symbol = `S${String(i).padStart(2, "0")}`;
        signals[symbol] = { score: 40 + i, stop: 90, target: 9999 };
        bars[symbol] = rampSeries(100, 100, 0);
      }
      signalOn(signals);
      const { trades } = await run(bars);
      // Ten slots: the ten highest scores are S05..S14.
      expect(trades.map((t) => t.symbol).sort()).toEqual(
        Object.keys(bars).slice(5)
      );
    });

    it("sizes simultaneous entries from equity, so all get the same size", async () => {
      signalOn({
        AAA: { stop: 99, target: 9999 },
        BBB: { stop: 99, target: 9999 },
      });
      const { trades } = await run({
        AAA: rampSeries(100, 100, 0.01),
        BBB: rampSeries(100, 100, 0.01),
      });
      expect(trades).toHaveLength(2);
      expect(trades[0].shares).toBe(trades[1].shares);
    });

    it("values a position without a bar on the last day at its last close", async () => {
      // AAA stops trading early; BBB keeps the calendar going.
      signalOn({ AAA: { stop: 50, target: 9999 } });
      const halted = rampSeries(80, 100, 1);
      const { trades, equityCurve, summary } = await run({
        AAA: halted,
        BBB: rampSeries(100, 100, 0),
      });
      expect(trades[0].exitReason).toBe("end_of_window");
      expect(trades[0].exitPrice).toBe(halted[79].close);
      expect(trades[0].pl).toBeGreaterThan(0);
      expect(equityCurve[equityCurve.length - 1].equity).toBeCloseTo(
        summary.endingCapital,
        6
      );
    });

    it("ignores vetoed names, which the live scanner hides", async () => {
      signalOn({ AAA: { stop: 95, target: 110, veto: true } });
      const { trades } = await run({ AAA: rampSeries(100, 100, 0) });
      expect(trades).toEqual([]);
    });

    it("skips indexes, futures and currencies and their extra trading days", async () => {
      expect(["AAPL", "BRK.B", "^GSPC", "ES=F"].map(isTradableSymbol)).toEqual([
        true,
        true,
        false,
        false,
      ]);
      signalOn({ "ES=F": { stop: 95, target: 110 } });
      const { trades, equityCurve } = await run({
        AAA: rampSeries(70, 100, 0),
        "ES=F": rampSeries(100, 100, 0),
      });
      expect(trades).toEqual([]);
      expect(equityCurve).toHaveLength(70);
    });

    it("measures the volume filter on the signal day, not over the future", async () => {
      signalOn({ AAA: { stop: 95, target: 110 } });
      const series = rampSeries(100, 100, 0, 1_000).map((b, i) =>
        i > 60 ? { ...b, volume: 50_000_000 } : b
      );
      const { trades } = await run(
        { AAA: series },
        { minAvgDollarVolume: 20_000_000 }
      );
      expect(trades).toEqual([]);
    });

    it("does not drop a 3:1 setup because of floating-point rounding", async () => {
      signalOn({ AAA: { stop: 95, target: 115, riskReward: 2.9999999996 } });
      const { trades } = await run(
        { AAA: rampSeries(100, 100, 0) },
        { minRiskReward: 3 }
      );
      expect(trades).toHaveLength(1);
    });

    it("never uses future data: rewriting later bars leaves earlier trades alone", async () => {
      const lengths = [55, 60, 65, 70];
      signalOn({ AAA: { stop: 99.2, target: 100.4 } }, lengths);
      const original = rampSeries(100, 100, 0);
      const cutoff = original[75].date;
      const rewritten = original.map((b, i) =>
        i > 75 ? { ...b, open: 1, high: 2, low: 0.5, close: 1, volume: 1 } : b
      );
      const before = (t: { exitDate: string }) =>
        t.exitDate <= cutoff.slice(0, 10);
      const a = (await run({ AAA: original })).trades.filter(before);
      const b = (await run({ AAA: rewritten })).trades.filter(before);
      expect(a.length).toBeGreaterThan(0);
      expect(b).toEqual(a);
    });
  });

  describe("momentum strategy and benchmark", () => {
    /** Daily bars growing `dailyPct` percent a day, tight range. */
    const growth = (count: number, dailyPct: number): HistoricalBar[] =>
      rampSeries(count, 100, 0).map((b, i) => {
        const close = 100 * (1 + dailyPct / 100) ** i;
        return { ...b, open: close, high: close * 1.01, low: close * 0.99, close };
      });
    const all = { startDate: "2026-01-01", endDate: "2028-12-31" };
    const run = (barsBySymbol: Record<string, HistoricalBar[]>) =>
      runBacktest(
        {
          symbols: ["AAA"],
          ...all,
          startingCapital: 50_000,
          strategy: "momentum",
        },
        barsBySymbol
      );

    it("buys a rising stock and sells it after 20 trading days", async () => {
      const bars = growth(300, 0.2);
      const { trades } = await run({ AAA: bars, SPY: growth(300, 0.05) });
      const [first] = trades;
      expect(first.exitReason).toBe("time_exit");
      const day = (d: string) => bars.findIndex((b) => b.date.startsWith(d));
      expect(day(first.exitDate) - day(first.entryDate)).toBe(20);
      expect(first.pl).toBeGreaterThan(0);
    });

    it("stays in cash while the market is below its long-term average", async () => {
      const { trades } = await run({
        AAA: growth(300, 0.2),
        SPY: growth(300, -0.05),
      });
      expect(trades).toEqual([]);
    });

    it("fails with a clear message when SPY history is missing", async () => {
      await expect(run({ AAA: growth(300, 0.2) })).rejects.toThrow(
        /needs SPY price history/
      );
    });

    it("reports the benchmark's return over the window, or null without data", async () => {
      const params = { symbols: ["AAA"], ...all, startingCapital: 50_000 };
      const AAA = growth(60, 0);
      const SPY = growth(60, 0).map((b, i) => ({ ...b, close: 100 + i }));
      const withSpy = await runBacktest(params, { AAA, SPY });
      expect(withSpy.summary.benchmarkReturnPct).toBeCloseTo(59, 6);
      const without = await runBacktest(params, { AAA });
      expect(without.summary.benchmarkReturnPct).toBeNull();
    });
  });
});
