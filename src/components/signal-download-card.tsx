"use client";

// Start button and progress for the one-off download of past insider
// trades and news. The work happens on the server; this card only looks.

import { useCallback, useEffect, useState } from "react";
import { log } from "@/lib/logger";

const POLL_MS = 15_000;

interface Download {
  kind: string;
  total: number;
  processed: number;
  failed: number;
  rowsAdded: number;
  waitingFor: string | null;
  finishedAt: string | null;
}

const LABEL: Record<string, string> = {
  insiders: "Insider trades (5 years)",
  news: "News (1 year)",
};
const WAITING: Record<string, string> = {
  "daily-updates": "waiting for today's regular updates to finish",
  provider: "paused, trying again within a minute",
};

function statusText(d: Download): string {
  if (d.finishedAt) return "done";
  if (d.waitingFor) return WAITING[d.waitingFor] ?? "waiting";
  return d.processed > 0 ? "downloading" : "starting";
}

export function SignalDownloadCard() {
  const [downloads, setDownloads] = useState<Download[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (method: "GET" | "POST") => {
    try {
      const res = await fetch("/api/historical/signals", { method });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setDownloads(body.downloads);
      setError(null);
    } catch (err) {
      log.warn("signal-download-card", "load.failure", { method, error: err });
      setError(err instanceof Error ? err.message : "Could not load.");
    }
  }, []);

  useEffect(() => {
    void load("GET");
    const id = setInterval(() => void load("GET"), POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  const busy = downloads?.some((d) => d.finishedAt === null) ?? false;
  const ready = downloads !== null && !busy;

  return (
    <section className="rounded-lg border border-white/[0.06] p-3 mb-4 text-[12px]">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[13px] font-semibold m-0">
            Past news and insider trades
          </h2>
          <p className="text-slate-400 mt-1 mb-0">
            Needed to test whether these signals work. Takes several hours in
            the background. If the app stops, it continues where it left off.
          </p>
        </div>
        <button
          onClick={() => void load("POST")}
          disabled={!ready}
          className="shrink-0 px-3 py-1.5 rounded-md font-semibold bg-cyan-500/10 border border-cyan-500/30 text-cyan-300 cursor-pointer hover:bg-cyan-500/20 disabled:opacity-50"
        >
          {busy ? "Running" : downloads?.length ? "Download again" : "Start download"}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-rose-300 mt-2 mb-0">
          {error}
        </p>
      )}
      {downloads?.map((d) => (
        <div key={d.kind} className="mt-3">
          <div className="flex justify-between gap-3">
            <span>
              {LABEL[d.kind] ?? d.kind}: {statusText(d)}
            </span>
            <span className="text-slate-400">
              {d.processed.toLocaleString("en-US")} of{" "}
              {d.total.toLocaleString("en-US")} stocks,{" "}
              {d.rowsAdded.toLocaleString("en-US")} new items
              {d.failed > 0 && `, ${d.failed} not available`}
            </span>
          </div>
          <progress
            aria-label={LABEL[d.kind] ?? d.kind}
            className="w-full h-1.5 mt-1"
            value={d.processed}
            max={Math.max(d.total, 1)}
          />
        </div>
      ))}
    </section>
  );
}
