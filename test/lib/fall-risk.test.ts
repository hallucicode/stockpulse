import { describe, it, expect } from "vitest";
import { assessFallRisk, compareFallRisk, levelForSwings } from "@/lib/fall-risk";
import { FALL_RISK_CONFIG } from "@/lib/config";

const { windowDays, minReturns } = FALL_RISK_CONFIG;

/** Prices that move up and down by the same daily percentage. */
function zigzag(dailyPct: number, changes: number, start = 100): number[] {
  const prices = [start];
  for (let i = 0; i < changes; i++) {
    const sign = i % 2 === 0 ? 1 : -1;
    prices.push(prices[i] * (1 + (sign * dailyPct) / 100));
  }
  return prices;
}

/** Repeatable pseudo-random prices (no Math.random in tests). */
function randomWalk(length: number, seed: number): number[] {
  let state = seed;
  const prices = [100];
  while (prices.length < length) {
    state = (state * 1103515245 + 12345) % 2147483648;
    prices.push(prices[prices.length - 1] * (1 + (state / 2147483648 - 0.5) / 20));
  }
  return prices;
}

describe("assessFallRisk", () => {
  it("matches a hand calculation", () => {
    // 126 changes of +1% / -1%: mean 0, sum of squares 126 × 0.01²,
    // so the sample standard deviation is 0.01 × sqrt(126 / 125).
    const expected = 0.01 * Math.sqrt(126 / 125) * Math.sqrt(252) * 100;
    const result = assessFallRisk(zigzag(1, 126));
    expect(result?.yearlySwingPct).toBeCloseTo(expected, 8);
    expect(result?.level).toBe("low"); // 15.9% a year
  });

  it("labels wilder stocks higher", () => {
    expect(assessFallRisk(zigzag(1.7, windowDays))?.level).toBe("medium");
    expect(assessFallRisk(zigzag(3, windowDays))?.level).toBe("high");
  });

  it("gives no label when there are too few prices", () => {
    expect(assessFallRisk([])).toBeNull();
    expect(assessFallRisk(zigzag(1, minReturns - 1))).toBeNull();
    expect(assessFallRisk(zigzag(1, minReturns))).not.toBeNull();
  });

  it("cannot see the future: later prices never change an earlier label", () => {
    const prices = randomWalk(400, 7);
    for (const day of [150, 220, 399]) {
      const known = prices.slice(0, day);
      const crashLater = [...known, ...known.map(() => 1)];
      expect(assessFallRisk(crashLater.slice(0, day))).toEqual(
        assessFallRisk(known)
      );
    }
  });

  it("ignores prices older than the window", () => {
    const recent = randomWalk(windowDays + 1, 3);
    const wildPast = zigzag(20, 60);
    expect(assessFallRisk([...wildPast, ...recent])).toEqual(
      assessFallRisk(recent)
    );
  });

  it("does not depend on the price unit (split or currency)", () => {
    const prices = randomWalk(200, 11);
    const scaled = assessFallRisk(prices.map((p) => p / 20));
    expect(scaled?.yearlySwingPct).toBeCloseTo(
      assessFallRisk(prices)!.yearlySwingPct,
      8
    );
  });

  it("skips missing prices instead of reading them as a crash to zero", () => {
    const prices = zigzag(1, windowDays);
    prices[50] = 0;
    prices[80] = NaN;
    expect(assessFallRisk(prices)?.level).toBe("low");
  });

  it("gives no label when most prices are missing", () => {
    const prices = zigzag(1, windowDays).map((p, i) => (i % 3 === 0 ? 0 : p));
    expect(assessFallRisk(prices)).toBeNull();
  });
});

describe("levelForSwings", () => {
  it.each([
    [0, "low"],
    [19.99, "low"],
    [20, "medium"],
    [34.99, "medium"],
    [35, "high"],
    [200, "high"],
  ])("%s%% a year is %s", (swings, level) => {
    expect(levelForSwings(swings)).toBe(level);
  });
});

describe("compareFallRisk", () => {
  const calm = { level: "low", yearlySwingPct: 10 } as const;
  const wild = { level: "high", yearlySwingPct: 50 } as const;

  it("orders by swings in the requested direction", () => {
    expect(compareFallRisk(calm, wild, "lowFirst")).toBeLessThan(0);
    expect(compareFallRisk(calm, wild, "highFirst")).toBeGreaterThan(0);
  });

  it("puts stocks without a label last in both directions", () => {
    for (const order of ["lowFirst", "highFirst"] as const) {
      expect(compareFallRisk(undefined, wild, order)).toBeGreaterThan(0);
      expect(compareFallRisk(calm, undefined, order)).toBeLessThan(0);
      expect(compareFallRisk(undefined, undefined, order)).toBe(0);
    }
  });
});
