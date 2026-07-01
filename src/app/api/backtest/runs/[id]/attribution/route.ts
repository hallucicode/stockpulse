// Phase 15c — GET per-signal attribution for a persisted backtest run.
//
// Reads the stored BacktestRun, decodes its resultJson, breaks down
// the trades by signal, and returns the attribution table + tuner
// suggestions in one shot.

import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { computePerSignalAttribution } from "@/lib/backtest-attribution";
import { suggestWeights } from "@/lib/weight-tuner";
import { SCORING_WEIGHTS } from "@/lib/config";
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
      log.warn("api.backtest", "attribution.parse.failure", {
        runId: params.id,
        error: err,
      });
      return NextResponse.json(
        { error: "Malformed stored result" },
        { status: 500 }
      );
    }
    const attribution = computePerSignalAttribution(result.trades);
    const suggestion = suggestWeights(
      SCORING_WEIGHTS as unknown as Record<string, number>,
      attribution
    );
    return NextResponse.json(
      { runId: params.id, attribution, suggestion },
      { status: 200 }
    );
  } catch (err) {
    log.error("api.backtest", "attribution.error", { error: err });
    return NextResponse.json(
      { error: "Failed to compute attribution" },
      { status: 500 }
    );
  }
}
