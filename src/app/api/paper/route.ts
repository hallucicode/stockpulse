// Phase 16 — paper trading.
//
// GET  → everything the /paper page shows ({ overview: null } = not started).
// POST → open the pretend account and prepare the first plan in the
//        background, since downloading prices takes a few minutes.

import { NextResponse } from "next/server";
import { log } from "@/lib/logger";
import {
  advancePaperTrading,
  getPaperOverview,
  startPaperTrading,
} from "@/lib/paper-trading-source";

export const dynamic = "force-dynamic";

// The usual cause right after an update: the new tables don't exist yet.
const FAILURE_HINT =
  "Paper trading is unavailable. If you just updated the app, stop it, run 'npm run db:push', and start it again. Otherwise see /logs.";

export async function GET() {
  try {
    return NextResponse.json({ overview: await getPaperOverview() });
  } catch (err) {
    log.error("api.paper", "read.error", { error: err });
    return NextResponse.json({ error: FAILURE_HINT }, { status: 500 });
  }
}

export async function POST() {
  try {
    const started = await startPaperTrading();
    advancePaperTrading().catch((err) =>
      // Not fatal: the hourly job tries again.
      log.error("paper-trading", "first-plan.error", { error: err })
    );
    return NextResponse.json(
      { overview: await getPaperOverview() },
      { status: started ? 201 : 200 }
    );
  } catch (err) {
    log.error("api.paper", "start.error", { error: err });
    return NextResponse.json({ error: FAILURE_HINT }, { status: 500 });
  }
}
