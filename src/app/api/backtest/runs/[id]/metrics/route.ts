// Phase 15c — GET metrics for a persisted backtest run.
//
// Reads the stored BacktestRun row, decodes its resultJson, computes
// metrics on the fly. Kept off the write-path (we don't cache metrics
// alongside the run) so metric-formula changes don't require re-runs.

import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { computeMetrics } from "@/lib/backtest-metrics";
import type { BacktestResult } from "@/lib/backtest";
import { log } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  if (!params.id) {
    return NextResponse.json({ error: "Missing run id" }, { status: 400 });
  }
  try {
    const row = await db.backtestRun.findUnique({ where: { id: params.id } });
    if (!row) {
      return NextResponse.json({ error: "Run not found" }, { status: 404 });
    }
    let result: BacktestResult;
    try {
      result = JSON.parse(row.resultJson) as BacktestResult;
    } catch (err) {
      log.warn("api.backtest", "metrics.parse.failure", {
        runId: params.id,
        error: err,
      });
      return NextResponse.json(
        { error: "Malformed stored result" },
        { status: 500 }
      );
    }
    const metrics = computeMetrics(
      result.trades,
      result.equityCurve,
      result.summary.startingCapital
    );
    return NextResponse.json({ runId: params.id, metrics }, { status: 200 });
  } catch (err) {
    log.error("api.backtest", "metrics.error", { error: err });
    return NextResponse.json(
      { error: "Failed to compute metrics" },
      { status: 500 }
    );
  }
}
