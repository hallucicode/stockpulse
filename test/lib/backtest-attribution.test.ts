import { describe, it, expect } from "vitest";
import { computePerSignalAttribution } from "@/lib/backtest-attribution";
import type { BacktestTrade } from "@/lib/backtest";

function trade(pl: number, signals: string[]): BacktestTrade {
  return {
    symbol: "AAA",
    entryDate: "2026-01-05T00:00:00.000Z",
    entryPrice: 100,
    exitDate: "2026-01-06T00:00:00.000Z",
    exitPrice: 100,
    shares: 10,
    exitReason: "target",
    pl,
    plPct: 0,
    signalsAtEntry: signals,
    scoreAtEntry: 0,
  };
}

describe("computePerSignalAttribution", () => {
  it("returns an empty array for an empty trade set", () => {
    expect(computePerSignalAttribution([])).toEqual([]);
  });

  it("omits signals that never fired (no zero-count noise)", () => {
    // All trades tag "RSI Oversold" — nothing else should appear.
    const trades = [trade(100, ["RSI Oversold"]), trade(-50, ["RSI Oversold"])];
    const attr = computePerSignalAttribution(trades);
    expect(attr).toHaveLength(1);
    expect(attr[0].signal).toBe("RSI Oversold");
  });

  it("groups trades by every signal they carry — one trade can populate multiple rows", () => {
    // Trade 1: +100 with RSI + MACD
    // Trade 2: +50 with RSI only
    // Trade 3: -75 with MACD only
    // Expected:
    //   RSI: 2 trades (+100, +50), win rate 100%, totalPL 150, avgPL 75
    //   MACD: 2 trades (+100, -75), win rate 50%, totalPL 25, avgPL 12.5
    const trades = [
      trade(100, ["RSI Oversold", "MACD Bullish"]),
      trade(50, ["RSI Oversold"]),
      trade(-75, ["MACD Bullish"]),
    ];
    const attr = computePerSignalAttribution(trades);
    expect(attr).toHaveLength(2);
    const rsi = attr.find((a) => a.signal === "RSI Oversold")!;
    expect(rsi.tradeCount).toBe(2);
    expect(rsi.winRate).toBe(1);
    expect(rsi.totalPL).toBe(150);
    expect(rsi.avgPL).toBe(75);
    const macd = attr.find((a) => a.signal === "MACD Bullish")!;
    expect(macd.tradeCount).toBe(2);
    expect(macd.winRate).toBe(0.5);
    expect(macd.totalPL).toBe(25);
    expect(macd.avgPL).toBe(12.5);
  });

  it("computes expectancy per signal from win/loss subsets", () => {
    // Signal X: 4 trades, 3 wins avg $50, 1 loss $-80.
    // winRate = 0.75, lossRate = 0.25, avgWin = 50, avgLoss = -80.
    // expectancy = 0.75 × 50 - 0.25 × 80 = 37.5 - 20 = 17.5.
    const trades = [
      trade(50, ["X"]),
      trade(50, ["X"]),
      trade(50, ["X"]),
      trade(-80, ["X"]),
    ];
    const attr = computePerSignalAttribution(trades);
    expect(attr[0].expectancy).toBeCloseTo(17.5, 10);
    expect(attr[0].avgWin).toBe(50);
    expect(attr[0].avgLoss).toBe(-80);
  });

  it("sorts by expectancy descending — highest-EV signal first", () => {
    // Two signals; one clearly positive, one clearly negative.
    const trades = [
      trade(100, ["Good"]),
      trade(100, ["Good"]),
      trade(-100, ["Bad"]),
      trade(-100, ["Bad"]),
    ];
    const attr = computePerSignalAttribution(trades);
    expect(attr[0].signal).toBe("Good");
    expect(attr[0].expectancy).toBeGreaterThan(0);
    expect(attr[1].signal).toBe("Bad");
    expect(attr[1].expectancy).toBeLessThan(0);
  });

  it("handles a signal with all losses (avgWin = 0)", () => {
    const trades = [
      trade(-50, ["OnlyLoser"]),
      trade(-30, ["OnlyLoser"]),
    ];
    const attr = computePerSignalAttribution(trades);
    expect(attr[0].winRate).toBe(0);
    expect(attr[0].avgWin).toBe(0);
    expect(attr[0].avgLoss).toBe(-40);
    // expectancy = 0 × 0 - 1 × 40 = -40.
    expect(attr[0].expectancy).toBe(-40);
  });

  it("handles a signal with all wins (avgLoss = 0)", () => {
    const trades = [
      trade(50, ["OnlyWinner"]),
      trade(70, ["OnlyWinner"]),
    ];
    const attr = computePerSignalAttribution(trades);
    expect(attr[0].winRate).toBe(1);
    expect(attr[0].avgWin).toBe(60);
    expect(attr[0].avgLoss).toBe(0);
    expect(attr[0].expectancy).toBe(60);
  });

  it("ignores trades with empty signalsAtEntry (no signals fired)", () => {
    const trades = [
      trade(100, []),
      trade(-50, []),
      trade(30, ["OnlySignal"]),
    ];
    const attr = computePerSignalAttribution(trades);
    expect(attr).toHaveLength(1);
    expect(attr[0].signal).toBe("OnlySignal");
    expect(attr[0].tradeCount).toBe(1);
  });

  it("sums signal-level totalPL correctly across a large mixed set", () => {
    // Signal X in 100 trades, signal Y in 50 of those + 30 others.
    // Verify sum of trade.pl matches per-signal totals when we aggregate.
    const trades: BacktestTrade[] = [];
    for (let i = 0; i < 100; i++) {
      trades.push(trade((i % 3 === 0 ? 1 : -1) * 50, ["X"]));
    }
    for (let i = 0; i < 50; i++) {
      // These trades already have "X"; add "Y" too.
      trades[i].signalsAtEntry.push("Y");
    }
    for (let i = 0; i < 30; i++) {
      trades.push(trade((i % 2 === 0 ? 1 : -1) * 25, ["Y"]));
    }
    const attr = computePerSignalAttribution(trades);
    const xRow = attr.find((a) => a.signal === "X")!;
    const yRow = attr.find((a) => a.signal === "Y")!;
    expect(xRow.tradeCount).toBe(100);
    expect(yRow.tradeCount).toBe(80); // 50 X∩Y + 30 Y-only
    // Verify totalPL matches direct sum.
    const xExpected = trades
      .filter((t) => t.signalsAtEntry.includes("X"))
      .reduce((s, t) => s + t.pl, 0);
    expect(xRow.totalPL).toBe(xExpected);
  });
});
