// One-off download of past insider trades and news.
//
// GET  → progress of both downloads (empty before the first start).
// POST → start them. The scheduler does the work in the background, so
//        this returns at once and closing the page changes nothing.

import { NextResponse } from "next/server";
import { log } from "@/lib/logger";
import {
  getSignalDownloads,
  startSignalDownloads,
} from "@/lib/signal-download-source";

export const dynamic = "force-dynamic";

function failure(err: unknown) {
  log.error("api.historical", "signals.error", { error: err });
  const missingKey =
    err instanceof Error && err.message.includes("FINNHUB_API_KEY");
  return NextResponse.json(
    {
      error: missingKey
        ? err.message
        : "The download is unavailable. If you just updated the app, stop it, run 'npm run db:push', and start it again. Otherwise see /logs.",
    },
    { status: 500 }
  );
}

export async function GET() {
  try {
    return NextResponse.json({ downloads: await getSignalDownloads() });
  } catch (err) {
    return failure(err);
  }
}

export async function POST() {
  try {
    await startSignalDownloads();
    return NextResponse.json({ downloads: await getSignalDownloads() });
  } catch (err) {
    return failure(err);
  }
}
