// Low / Medium / High risk label.
//
// Answers one question: how often did stocks that swing this much fall
// sharply soon afterwards? It is the only label that passed our tests, and
// it says nothing about whether a stock will go up. The test is described
// in DONE.md, Phase 16.2; cut-offs and observed rates are in config.ts.
//
// Pure module: no I/O, no clock, no DB.

import { FALL_RISK_CONFIG } from "./config";
import type { FallRisk, FallRiskLevel } from "@/types";

/** Day-to-day changes as fractions. Pairs with a missing price are skipped. */
function dailyReturns(closes: number[]): number[] {
  const returns: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const change = closes[i] / closes[i - 1] - 1;
    if (closes[i] > 0 && closes[i - 1] > 0 && Number.isFinite(change)) {
      returns.push(change);
    }
  }
  return returns;
}

function sampleStdDev(values: number[]): number {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const squares = values.reduce((sum, v) => sum + (v - mean) ** 2, 0);
  return Math.sqrt(squares / (values.length - 1));
}

export function levelForSwings(yearlySwingPct: number): FallRiskLevel {
  if (yearlySwingPct < FALL_RISK_CONFIG.mediumFromPct) return "low";
  if (yearlySwingPct < FALL_RISK_CONFIG.highFromPct) return "medium";
  return "high";
}

/**
 * Label a stock from its closing prices, oldest first. Only the last
 * `windowDays` changes count.
 *
 * Returns null when there are too few prices. A guessed label would look
 * the same as a tested one, so callers show "no label" instead.
 */
export function assessFallRisk(closes: number[]): FallRisk | null {
  const returns = dailyReturns(closes.slice(-(FALL_RISK_CONFIG.windowDays + 1)));
  if (returns.length < FALL_RISK_CONFIG.minReturns) return null;
  const yearlySwingPct =
    sampleStdDev(returns) *
    Math.sqrt(FALL_RISK_CONFIG.tradingDaysPerYear) *
    100;
  return { level: levelForSwings(yearlySwingPct), yearlySwingPct };
}

/** Sort helper. Stocks without a label always come last. */
export function compareFallRisk(
  a: FallRisk | undefined,
  b: FallRisk | undefined,
  order: "lowFirst" | "highFirst"
): number {
  if (!a || !b) return Number(!a) - Number(!b);
  const difference = a.yearlySwingPct - b.yearlySwingPct;
  return order === "lowFirst" ? difference : -difference;
}
