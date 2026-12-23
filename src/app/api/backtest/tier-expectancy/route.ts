// GET the observed per-tier expectancy from the most-recent backtest run.
//
// This feeds the evidence banner at the top of the scanner, which gives the
// user honest evidence of how recommendations at each tier have historically
// performed. Reading the latest run (rather than a hard-coded number) means
// the display updates the next time a backtest is stored. Runs made with
// older simulator rules are ignored.
//
// Having no such run is not an error condition — the front-end simply
// hides the banner. So we return 404 for "no data" and 500 only
// for parse/DB failures.

import { NextResponse } from "next/server";
import { findLatestComparableRun } from "@/lib/backtest-source";
import { groupTradesByTier } from "@/lib/tier-expectancy";
import type { BacktestResult } from "@/lib/backtest";
import { log } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const row = await findLatestComparableRun();
    if (!row) {
      return NextResponse.json(
        { error: "No backtest runs stored yet" },
        { status: 404 }
      );
    }
    let result: BacktestResult;
    try {
      result = JSON.parse(row.resultJson) as BacktestResult;
    } catch (err) {
      log.warn("api.backtest", "tier-expectancy.parse.failure", {
        runId: row.id,
        error: err,
      });
      return NextResponse.json(
        { error: "Malformed stored result" },
        { status: 500 }
      );
    }
    const tiers = groupTradesByTier(result.trades);
    return NextResponse.json(
      {
        tiers,
        sourceRunId: row.id,
        sourceRunStartedAt: row.startedAt,
      },
      { status: 200 }
    );
  } catch (err) {
    log.error("api.backtest", "tier-expectancy.error", { error: err });
    return NextResponse.json(
      { error: "Failed to compute tier expectancy" },
      { status: 500 }
    );
  }
}
