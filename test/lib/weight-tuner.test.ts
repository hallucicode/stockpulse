import { describe, it, expect } from "vitest";
import {
  suggestWeights,
  SIGNAL_LABEL_TO_WEIGHT_KEY,
} from "@/lib/weight-tuner";
import type { SignalAttribution } from "@/lib/backtest-attribution";

function attrRow(overrides: Partial<SignalAttribution>): SignalAttribution {
  return {
    signal: "RSI Oversold",
    tradeCount: 50,
    winRate: 0.5,
    avgPL: 10,
    totalPL: 500,
    expectancy: 10,
    avgWin: 100,
    avgLoss: -80,
    ...overrides,
  };
}

const BASE_WEIGHTS = {
  rsiOversold: 30,
  rsiLow: 15,
  rsiHigh: -15,
  rsiOverbought: -30,
  bollingerLower: 25,
  bollingerUpper: -25,
  smaCrossBullish: 10,
  smaCrossBearish: -10,
  macdBullish: 10,
  macdBearish: -10,
  weeklyDip: 20,
  weeklyRally: -20,
  capitulationVolume: 15,
};

describe("SIGNAL_LABEL_TO_WEIGHT_KEY", () => {
  it("covers every buy-side signal the tuner should be able to adjust", () => {
    // Sanity — the map is meant to translate labels to weight keys.
    // If a common label is missing here, the tuner will silently ignore it.
    for (const label of [
      "RSI Oversold",
      "RSI Low",
      "Below Lower Bollinger",
      "MACD Bullish",
      "Sharp Weekly Dip",
    ]) {
      expect(SIGNAL_LABEL_TO_WEIGHT_KEY[label]).toBeDefined();
    }
  });
});

describe("suggestWeights — basic cases", () => {
  it("returns empty suggestions for an empty attribution", () => {
    const r = suggestWeights(BASE_WEIGHTS, []);
    expect(r.suggestions).toEqual([]);
    expect(r.unmappedSignals).toEqual([]);
    expect(r.untouchedKeys.length).toBeGreaterThan(0); // all keys untouched
  });

  it("returns empty result if no attribution rows map to known weight keys", () => {
    const r = suggestWeights(BASE_WEIGHTS, [
      attrRow({ signal: "Unknown Signal", tradeCount: 100 }),
    ]);
    expect(r.suggestions).toEqual([]);
    expect(r.unmappedSignals).toEqual(["Unknown Signal"]);
  });
});

describe("suggestWeights — positive-EV signal", () => {
  it("boosts a positive-EV signal proportional to expectancy", () => {
    const r = suggestWeights(BASE_WEIGHTS, [
      attrRow({
        signal: "RSI Oversold",
        expectancy: 40, // strong positive
        tradeCount: 100,
      }),
    ]);
    const s = r.suggestions[0];
    expect(s.weightKey).toBe("rsiOversold");
    expect(s.newWeight).toBeGreaterThan(s.oldWeight);
    // factor = 1 + 40 × 0.5 / 100 = 1.2 → 30 × 1.2 = 36.
    expect(s.newWeight).toBe(36);
  });

  it("caps boost at maxMultiplier (default 3×)", () => {
    // Absurdly-large expectancy shouldn't multiply oldWeight by 100.
    const r = suggestWeights(BASE_WEIGHTS, [
      attrRow({
        signal: "RSI Oversold",
        expectancy: 10_000,
        tradeCount: 100,
      }),
    ]);
    const s = r.suggestions[0];
    expect(s.newWeight).toBe(90); // 30 × 3 = 90.
  });

  it("never reduces an already-positive signal (one-directional boost)", () => {
    const r = suggestWeights(BASE_WEIGHTS, [
      attrRow({
        signal: "RSI Oversold",
        expectancy: 0, // zero
        tradeCount: 100,
      }),
    ]);
    const s = r.suggestions[0];
    expect(s.newWeight).toBe(30); // factor = 1 → stays at 30.
  });
});

describe("suggestWeights — negative-EV signal", () => {
  it("halves a mildly-negative-EV signal", () => {
    const r = suggestWeights(BASE_WEIGHTS, [
      attrRow({
        signal: "RSI Oversold",
        expectancy: -10, // between 0 and threshold (-20)
        tradeCount: 100,
      }),
    ]);
    const s = r.suggestions[0];
    expect(s.newWeight).toBe(15); // 30 × 0.5 = 15.
    expect(s.reason).toMatch(/mildly -EV/);
  });

  it("zeroes a strongly-negative-EV signal", () => {
    const r = suggestWeights(BASE_WEIGHTS, [
      attrRow({
        signal: "RSI Oversold",
        expectancy: -50, // below threshold (-20)
        tradeCount: 100,
      }),
    ]);
    const s = r.suggestions[0];
    expect(s.newWeight).toBe(0);
    expect(s.reason).toMatch(/strongly -EV/);
  });
});

describe("suggestWeights — sample-size guard", () => {
  it("leaves weights untouched when tradeCount < minTradeCount", () => {
    const r = suggestWeights(BASE_WEIGHTS, [
      attrRow({
        signal: "RSI Oversold",
        expectancy: -50, // would zero it out
        tradeCount: 3, // but only 3 trades
      }),
    ]);
    const s = r.suggestions[0];
    expect(s.newWeight).toBe(s.oldWeight);
    expect(s.reason).toMatch(/insufficient sample/);
  });

  it("respects custom minTradeCount override", () => {
    const r = suggestWeights(
      BASE_WEIGHTS,
      [
        attrRow({
          signal: "RSI Oversold",
          expectancy: -50,
          tradeCount: 20,
        }),
      ],
      { minTradeCount: 25 }
    );
    // 20 < 25, so untouched.
    expect(r.suggestions[0].newWeight).toBe(r.suggestions[0].oldWeight);
  });
});

describe("suggestWeights — output ordering + surface area", () => {
  it("sorts suggestions by |delta| descending — biggest changes first", () => {
    // Design deltas we can hand-compute:
    //   RSI Oversold (old=30): expectancy=-5 → halve → 15. |Δ|=15.
    //   MACD Bullish (old=10): expectancy=-50 → zero → 0. |Δ|=10.
    //   Below Lower Bollinger (old=25): expectancy=400 (huge) → capped
    //     at ×3 → 75. |Δ|=50.
    const r = suggestWeights(BASE_WEIGHTS, [
      attrRow({ signal: "RSI Oversold", expectancy: -5, tradeCount: 100 }),
      attrRow({ signal: "MACD Bullish", expectancy: -50, tradeCount: 100 }),
      attrRow({
        signal: "Below Lower Bollinger",
        expectancy: 400,
        tradeCount: 100,
      }),
    ]);
    expect(r.suggestions[0].signal).toBe("Below Lower Bollinger");
    expect(r.suggestions[1].signal).toBe("RSI Oversold");
    expect(r.suggestions[2].signal).toBe("MACD Bullish");
  });

  it("returns untouchedKeys for weight keys not present in attribution", () => {
    const weights = { ...BASE_WEIGHTS, someMetaKey: 999 };
    const r = suggestWeights(weights, [
      attrRow({ signal: "RSI Oversold", tradeCount: 100 }),
    ]);
    // Every key OTHER than rsiOversold should be in untouchedKeys,
    // including keys that aren't signals at all (e.g. thresholds).
    expect(r.untouchedKeys).not.toContain("rsiOversold");
    expect(r.untouchedKeys).toContain("bollingerLower");
    expect(r.untouchedKeys).toContain("someMetaKey");
  });

  it("surfaces unmappedSignals for labels not in the label-to-key map", () => {
    const r = suggestWeights(BASE_WEIGHTS, [
      attrRow({ signal: "Some New Signal", tradeCount: 100 }),
      attrRow({ signal: "Another New Signal", tradeCount: 100 }),
      attrRow({ signal: "Some New Signal", tradeCount: 50 }), // duplicate
    ]);
    expect(r.unmappedSignals).toEqual([
      "Some New Signal",
      "Another New Signal",
    ]);
  });
});
