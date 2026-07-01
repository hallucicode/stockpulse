// Phase 15c — professional backtest metrics.
//
// Pure functions over BacktestTrade[] + EquityPoint[]. All formulas are
// standard financial math (see e.g. Bacon "Practical Portfolio Performance
// Measurement and Attribution"). Kept in one module so the definitions
// are easy to audit and update as the strategy evolves.
//
// A "trading year" is 252 bars by convention (US market days). Annualised
// metrics use 252, not 365.

import type { BacktestTrade, EquityPoint } from "./backtest";

const TRADING_DAYS_PER_YEAR = 252;
/** US risk-free rate proxy (rough — 3-month T-bill in the current
 *  environment). Only used for Sharpe; not a load-bearing number since
 *  we're comparing strategy-to-strategy, not to a market benchmark. */
const RISK_FREE_RATE = 0.04;

export interface BacktestMetrics {
  /** Total return over the window, as a fraction (0.10 = +10%). */
  totalReturn: number;
  /** Compound annual growth rate, as a fraction. */
  cagr: number;
  /** Number of trading days in the equity-curve window. */
  windowDays: number;

  /** Annualised Sharpe ratio (returns / stddev of returns). */
  sharpe: number;
  /** Annualised Sortino ratio (returns / stddev of *downside* returns). */
  sortino: number;
  /** CAGR / max drawdown. High is good. */
  calmar: number;

  /** Deepest equity dip below the running high-water mark, as a fraction. */
  maxDrawdown: number;
  /** Longest run of consecutive days below the high-water mark. */
  longestDrawdownDays: number;
  /** Fraction of the window spent below the high-water mark. */
  timeUnderwater: number;

  /** Fraction of trades with pl > 0. */
  winRate: number;
  /** Sum of wins / abs(sum of losses). > 1.0 means profitable. */
  profitFactor: number;
  /** Expected P&L per trade in dollars. */
  expectancy: number;
  /** Mean P&L across winning trades ($). */
  avgWin: number;
  /** Mean P&L across losing trades (negative $). */
  avgLoss: number;
  /** Number of trades in the input. */
  tradeCount: number;
}

/**
 * Compound daily returns from the equity curve into a simple annual rate.
 * Uses `equity[i] / equity[i-1] - 1` as the per-day return.
 *
 * Returns 0 when the series is too short to compute anything meaningful.
 */
function dailyReturns(equityCurve: EquityPoint[]): number[] {
  const rs: number[] = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prev = equityCurve[i - 1].equity;
    const cur = equityCurve[i].equity;
    if (prev <= 0) {
      rs.push(0);
      continue;
    }
    rs.push(cur / prev - 1);
  }
  return rs;
}

function mean(xs: number[]): number {
  if (xs.length === 0) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/** Population standard deviation (divide by N, not N-1). */
function stddev(xs: number[]): number {
  if (xs.length === 0) return 0;
  const m = mean(xs);
  const v = mean(xs.map((x) => (x - m) ** 2));
  return Math.sqrt(v);
}

/**
 * Sharpe ratio, annualised. Formula:
 *   Sharpe = ((mean daily return × 252) - risk-free rate) / (stddev × sqrt(252))
 *
 * Returns 0 when there's no variance (flat curve).
 */
function computeSharpe(dailyRs: number[]): number {
  if (dailyRs.length === 0) return 0;
  const sd = stddev(dailyRs);
  if (sd === 0) return 0;
  const annualReturn = mean(dailyRs) * TRADING_DAYS_PER_YEAR;
  const annualStddev = sd * Math.sqrt(TRADING_DAYS_PER_YEAR);
  return (annualReturn - RISK_FREE_RATE) / annualStddev;
}

/**
 * Sortino ratio — Sharpe but using only downside deviation.
 *
 *   Sortino = (annualised return - risk-free) / annualised-downside-stddev
 */
function computeSortino(dailyRs: number[]): number {
  if (dailyRs.length === 0) return 0;
  const downside = dailyRs.filter((r) => r < 0);
  if (downside.length === 0) {
    // No losing days — Sortino is technically infinite, but returning
    // a bounded "very good" sentinel keeps consumers sane.
    return 10;
  }
  const downsideSd = stddev(downside);
  if (downsideSd === 0) return 0;
  const annualReturn = mean(dailyRs) * TRADING_DAYS_PER_YEAR;
  const annualDownside = downsideSd * Math.sqrt(TRADING_DAYS_PER_YEAR);
  return (annualReturn - RISK_FREE_RATE) / annualDownside;
}

/**
 * Drawdown analysis: walk the equity curve, track running high-water
 * mark, and record the maximum peak-to-trough drop (as a fraction of
 * the peak), the longest run of consecutive underwater days, and the
 * fraction of the whole window spent below the HWM.
 */
function computeDrawdown(equityCurve: EquityPoint[]): {
  maxDrawdown: number;
  longestDrawdownDays: number;
  timeUnderwater: number;
} {
  if (equityCurve.length === 0) {
    return { maxDrawdown: 0, longestDrawdownDays: 0, timeUnderwater: 0 };
  }
  let hwm = equityCurve[0].equity;
  let maxDD = 0;
  let currentDrawdownDays = 0;
  let longestDrawdownDays = 0;
  let underwaterDays = 0;
  for (const point of equityCurve) {
    // A point AT the high-water mark isn't "underwater" — only strictly
    // below counts. Otherwise the very first bar (equity === hwm) would
    // register as day 1 of a drawdown.
    if (point.equity >= hwm) {
      hwm = point.equity;
      currentDrawdownDays = 0;
    } else {
      currentDrawdownDays += 1;
      underwaterDays += 1;
      const dd = hwm > 0 ? (hwm - point.equity) / hwm : 0;
      if (dd > maxDD) maxDD = dd;
      if (currentDrawdownDays > longestDrawdownDays) {
        longestDrawdownDays = currentDrawdownDays;
      }
    }
  }
  return {
    maxDrawdown: maxDD,
    longestDrawdownDays,
    timeUnderwater: underwaterDays / equityCurve.length,
  };
}

/**
 * Compute all metrics for one backtest result. The `startingCapital`
 * argument is used to compute the total-return fraction; the equity
 * curve alone doesn't give us that if the strategy never traded.
 */
export function computeMetrics(
  trades: BacktestTrade[],
  equityCurve: EquityPoint[],
  startingCapital: number
): BacktestMetrics {
  const wins = trades.filter((t) => t.pl > 0);
  const losses = trades.filter((t) => t.pl < 0);
  const winRate = trades.length > 0 ? wins.length / trades.length : 0;
  const winsTotal = wins.reduce((s, t) => s + t.pl, 0);
  const lossesTotal = losses.reduce((s, t) => s + t.pl, 0); // negative
  const profitFactor =
    lossesTotal < 0 ? winsTotal / Math.abs(lossesTotal) : winsTotal > 0 ? Infinity : 0;
  const avgWin = wins.length > 0 ? winsTotal / wins.length : 0;
  const avgLoss = losses.length > 0 ? lossesTotal / losses.length : 0;
  const expectancy =
    trades.length > 0
      ? trades.reduce((s, t) => s + t.pl, 0) / trades.length
      : 0;

  const endingEquity =
    equityCurve.length > 0
      ? equityCurve[equityCurve.length - 1].equity
      : startingCapital;
  const totalReturn =
    startingCapital > 0
      ? (endingEquity - startingCapital) / startingCapital
      : 0;
  const windowDays = equityCurve.length;
  const years = windowDays / TRADING_DAYS_PER_YEAR;
  const cagr =
    startingCapital > 0 && years > 0 && endingEquity > 0
      ? Math.pow(endingEquity / startingCapital, 1 / years) - 1
      : 0;

  const dailyRs = dailyReturns(equityCurve);
  const sharpe = computeSharpe(dailyRs);
  const sortino = computeSortino(dailyRs);
  const { maxDrawdown, longestDrawdownDays, timeUnderwater } =
    computeDrawdown(equityCurve);
  const calmar = maxDrawdown > 0 ? cagr / maxDrawdown : cagr > 0 ? Infinity : 0;

  return {
    totalReturn,
    cagr,
    windowDays,
    sharpe,
    sortino,
    calmar,
    maxDrawdown,
    longestDrawdownDays,
    timeUnderwater,
    winRate,
    profitFactor,
    expectancy,
    avgWin,
    avgLoss,
    tradeCount: trades.length,
  };
}
