import { describe, it, expect } from "vitest";
import {
  scoreToTier,
  groupTradesByTier,
} from "@/lib/tier-expectancy";
import type { BacktestTrade } from "@/lib/backtest";

function trade(overrides: Partial<BacktestTrade>): BacktestTrade {
  return {
    symbol: "AAA",
    entryDate: "2026-01-05T00:00:00.000Z",
    entryPrice: 100,
    exitDate: "2026-01-15T00:00:00.000Z",
    exitPrice: 105,
    shares: 10,
    exitReason: "target",
    pl: 50,
    plPct: 5,
    signalsAtEntry: [],
    scoreAtEntry: 50,
    ...overrides,
  };
}

describe("scoreToTier", () => {
  it("maps scores to the same tiers analyzeStock uses", () => {
    // Thresholds: strongBuy=40, buy=15, sell=-15, strongSell=-40.
    expect(scoreToTier(100)).toBe("STRONG_BUY");
    expect(scoreToTier(40)).toBe("STRONG_BUY"); // inclusive boundary
    expect(scoreToTier(39)).toBe("BUY");
    expect(scoreToTier(15)).toBe("BUY"); // inclusive boundary
    expect(scoreToTier(14)).toBe("HOLD");
    expect(scoreToTier(0)).toBe("HOLD");
    expect(scoreToTier(-14)).toBe("HOLD");
    // Note: HOLD uses strict > sell (-15), so exactly -15 falls to SELL.
    expect(scoreToTier(-15)).toBe("SELL");
    expect(scoreToTier(-40)).toBe("STRONG_SELL");
    expect(scoreToTier(-100)).toBe("STRONG_SELL");
  });
});

describe("groupTradesByTier — empty and single-tier", () => {
  it("returns zero-trade stats for every tier when trades is empty", () => {
    const r = groupTradesByTier([]);
    for (const tier of ["STRONG_BUY", "BUY", "HOLD", "SELL", "STRONG_SELL"] as const) {
      expect(r[tier].tradeCount).toBe(0);
      expect(Number.isNaN(r[tier].winRate)).toBe(true);
      expect(r[tier].expectancy).toBe(0);
      expect(r[tier].totalPL).toBe(0);
    }
  });

  it("routes trades to STRONG_BUY when scoreAtEntry ≥ 40", () => {
    const r = groupTradesByTier([
      trade({ scoreAtEntry: 45, pl: 100 }),
      trade({ scoreAtEntry: 80, pl: 200 }),
    ]);
    expect(r.STRONG_BUY.tradeCount).toBe(2);
    expect(r.BUY.tradeCount).toBe(0);
    expect(r.STRONG_BUY.totalPL).toBe(300);
  });

  it("routes trades to BUY when 15 ≤ scoreAtEntry < 40", () => {
    const r = groupTradesByTier([
      trade({ scoreAtEntry: 15, pl: 50 }),
      trade({ scoreAtEntry: 39, pl: 25 }),
    ]);
    expect(r.BUY.tradeCount).toBe(2);
    expect(r.STRONG_BUY.tradeCount).toBe(0);
  });
});

describe("groupTradesByTier — statistics math", () => {
  it("computes winRate, expectancy, avgWin, avgLoss correctly for a mixed tier", () => {
    // 4 trades, all in STRONG_BUY (score=50):
    //   +100, +200 → wins (2)  → avgWin = 150
    //   -50, -150 → losses (2) → avgLoss = -100
    // winRate = 0.5, lossRate = 0.5.
    // expectancy = 0.5 × 150 − 0.5 × 100 = 25.
    const r = groupTradesByTier([
      trade({ scoreAtEntry: 50, pl: 100 }),
      trade({ scoreAtEntry: 50, pl: 200 }),
      trade({ scoreAtEntry: 50, pl: -50 }),
      trade({ scoreAtEntry: 50, pl: -150 }),
    ]);
    const s = r.STRONG_BUY;
    expect(s.tradeCount).toBe(4);
    expect(s.winRate).toBe(0.5);
    expect(s.avgWin).toBe(150);
    expect(s.avgLoss).toBe(-100);
    expect(s.expectancy).toBe(25);
    expect(s.totalPL).toBe(100);
  });

  it("handles the all-losses case without dividing by zero on avgWin", () => {
    const r = groupTradesByTier([
      trade({ scoreAtEntry: 50, pl: -30 }),
      trade({ scoreAtEntry: 50, pl: -70 }),
    ]);
    const s = r.STRONG_BUY;
    expect(s.winRate).toBe(0);
    expect(s.avgWin).toBe(0);
    expect(s.avgLoss).toBe(-50);
    // expectancy = 0 × 0 − 1 × 50 = -50.
    expect(s.expectancy).toBe(-50);
  });

  it("handles the all-wins case without dividing by zero on avgLoss", () => {
    const r = groupTradesByTier([
      trade({ scoreAtEntry: 50, pl: 40 }),
      trade({ scoreAtEntry: 50, pl: 60 }),
    ]);
    const s = r.STRONG_BUY;
    expect(s.winRate).toBe(1);
    expect(s.avgWin).toBe(50);
    expect(s.avgLoss).toBe(0);
    expect(s.expectancy).toBe(50);
  });

  it("ignores break-even trades (pl === 0) when computing avgWin/avgLoss but still counts them in tradeCount", () => {
    // 2 wins, 1 break-even, 1 loss → tradeCount=4, winRate=0.5, lossRate=0.25.
    // avgWin = 100, avgLoss = -80.
    // expectancy = 0.5 × 100 − 0.25 × 80 = 50 − 20 = 30.
    const r = groupTradesByTier([
      trade({ scoreAtEntry: 50, pl: 100 }),
      trade({ scoreAtEntry: 50, pl: 100 }),
      trade({ scoreAtEntry: 50, pl: 0 }),
      trade({ scoreAtEntry: 50, pl: -80 }),
    ]);
    const s = r.STRONG_BUY;
    expect(s.tradeCount).toBe(4);
    expect(s.winRate).toBe(0.5);
    expect(s.expectancy).toBe(30);
  });
});

describe("groupTradesByTier — cross-tier grouping", () => {
  it("groups trades into the correct tier by scoreAtEntry, independently", () => {
    // Two STRONG_BUY winners, one BUY loser. Tiers don't leak into each other.
    const r = groupTradesByTier([
      trade({ scoreAtEntry: 80, pl: 100 }),
      trade({ scoreAtEntry: 60, pl: 200 }),
      trade({ scoreAtEntry: 20, pl: -50 }),
    ]);
    expect(r.STRONG_BUY.tradeCount).toBe(2);
    expect(r.STRONG_BUY.totalPL).toBe(300);
    expect(r.BUY.tradeCount).toBe(1);
    expect(r.BUY.totalPL).toBe(-50);
    // Other tiers stay empty.
    expect(r.HOLD.tradeCount).toBe(0);
    expect(r.SELL.tradeCount).toBe(0);
    expect(r.STRONG_SELL.tradeCount).toBe(0);
  });
});
