"use client";

// Phase 16 — /paper: how the momentum strategy does on days nobody has
// seen yet, with pretend money.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Sparkline } from "@/components/sparkline";
import { BACKTEST_CONFIG } from "@/lib/config";
import { log } from "@/lib/logger";
import type { PaperOverview } from "@/lib/paper-trading-source";

const POLL_MS = 30_000;
const MAX_POSITIONS = BACKTEST_CONFIG.maxOpenPositions;

const EXIT_LABEL: Record<string, string> = {
  stop: "Stop hit",
  target: "Target reached",
  time_exit: "Held a month",
};

const money = (v: number) =>
  `$${v.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
const signedMoney = (v: number) => `${v < 0 ? "-" : "+"}${money(Math.abs(v))}`;
const signedPct = (v: number) => `${v < 0 ? "" : "+"}${v.toFixed(1)}%`;
const tone = (v: number) => (v < 0 ? "text-rose-300" : "text-emerald-300");

export default function PaperPage() {
  // undefined = still loading, null = not started.
  const [overview, setOverview] = useState<PaperOverview | null | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const load = useCallback(async (method: "GET" | "POST") => {
    try {
      const res = await fetch("/api/paper", { method });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setOverview(body.overview);
      setError(null);
    } catch (err) {
      log.warn("paper-page", "load.failure", { method, error: err });
      setError(err instanceof Error ? err.message : "Could not load the page.");
    }
  }, []);

  useEffect(() => {
    void load("GET");
    const id = setInterval(() => void load("GET"), POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  const start = async () => {
    setStarting(true);
    await load("POST");
    setStarting(false);
  };

  return (
    <div className="p-4 max-w-5xl mx-auto text-[12px]">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h1 className="text-xl font-extrabold m-0">Paper trading</h1>
          <p className="text-slate-400 mt-1 mb-0">
            Pretend trades with the momentum strategy, from today onwards. No
            real money and no broker involved.
          </p>
        </div>
        <Link href="/admin" className="text-slate-400 hover:text-slate-200">
          ← Admin
        </Link>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-200 p-3 mb-4"
        >
          {error}
        </div>
      )}
      {overview === undefined && !error && (
        <p className="text-slate-500">Loading…</p>
      )}
      {overview === null && <NotStarted onStart={start} busy={starting} />}
      {overview && <Dashboard overview={overview} />}
    </div>
  );
}

function NotStarted({ onStart, busy }: { onStart: () => void; busy: boolean }) {
  return (
    <Card title="Not started yet">
      <ul className="list-disc text-slate-300 mt-0 mb-3 pl-4 space-y-1">
        <li>Starts with a pretend $50,000.</li>
        <li>
          Each evening it plans which stocks to buy at the next market open,
          with the same rules as the backtest.
        </li>
        <li>
          It holds at most {MAX_POSITIONS} stocks and sells each after about a
          month. While the market is falling it buys nothing.
        </li>
        <li>
          Keep the app running on weekdays. If it was off, it catches up later
          and marks those days as late.
        </li>
      </ul>
      <button
        onClick={onStart}
        disabled={busy}
        className="px-4 py-1.5 rounded-md font-semibold bg-cyan-500/10 border border-cyan-500/30 text-cyan-300 cursor-pointer hover:bg-cyan-500/20 disabled:opacity-50"
      >
        {busy ? "Starting…" : "Start paper trading"}
      </button>
    </Card>
  );
}

function Dashboard({ overview: o }: { overview: PaperOverview }) {
  if (o.lastSession === null) {
    return (
      <Card title="Preparing the first plan">
        <p className="text-slate-300 m-0">
          Downloading a year of prices for every stock on your watchlist. This
          takes several minutes. The page updates by itself.
        </p>
      </Card>
    );
  }
  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
        <Stat label="Account value" value={money(o.equity)} />
        <Stat
          label="Result so far"
          value={signedPct(o.returnPct)}
          className={tone(o.returnPct)}
        />
        <Stat
          label="S&P 500, same days"
          value={
            o.benchmarkReturnPct === null
              ? "—"
              : signedPct(o.benchmarkReturnPct)
          }
        />
        <Stat label="Up to and including" value={o.lastSession} />
      </div>
      <p className="text-slate-500 mt-0 mb-3">
        Started {o.startedAt.slice(0, 10)}. Give it several months: a few weeks
        of results are mostly luck.
        {o.lateSessions > 0 &&
          ` ${o.lateSessions} trading day(s) were filled in late because the app was off.`}
      </p>

      {o.equityCurve.length > 1 && (
        <Card title="Account value over time">
          <Sparkline
            data={o.equityCurve.map((p) => p.equity)}
            width={600}
            height={80}
          />
        </Card>
      )}

      <Table
        title="Planned for the next market open"
        empty={
          o.open.length >= MAX_POSITIONS
            ? `Nothing to buy: all ${MAX_POSITIONS} places are taken.`
            : "Nothing to buy. The strategy buys only while the S&P 500 is above its 200-day average, and otherwise waits in cash. That is normal and can last for months."
        }
        head={["Stock", "Last price", "Past-year gain"]}
        rows={o.orders.map((x) => [
          x.symbol,
          `$${x.signalClose.toFixed(2)}`,
          signedPct(x.pastYearGainPct),
        ])}
      />
      <Table
        title="Open positions"
        empty="No open positions."
        head={["Stock", "Bought", "Shares", "Now", "Sell if below", "Result"]}
        rows={o.open.map((x) => [
          x.symbol,
          `${x.entryDate} at $${x.entryPrice.toFixed(2)}`,
          x.shares.toLocaleString("en-US", { maximumFractionDigits: 2 }),
          `$${x.lastClose.toFixed(2)}`,
          `$${x.stopPrice.toFixed(2)}`,
          <span key="pl" className={tone(x.pl)}>
            {signedMoney(x.pl)}
          </span>,
        ])}
      />
      <Table
        title="Closed trades"
        empty="No closed trades yet."
        head={["Stock", "Bought", "Sold", "Why", "Result"]}
        rows={o.closed.map((x) => [
          x.symbol,
          `${x.entryDate} at $${x.entryPrice.toFixed(2)}`,
          `${x.exitDate} at $${x.exitPrice.toFixed(2)}`,
          EXIT_LABEL[x.exitReason] ?? x.exitReason,
          <span key="pl" className={tone(x.pl)}>
            {signedMoney(x.pl)}
          </span>,
        ])}
      />
    </>
  );
}

function Card({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border border-white/[0.06] p-3 mb-3 overflow-x-auto">
      <h2 className="text-[13px] font-semibold mt-0 mb-2">{title}</h2>
      {children}
    </section>
  );
}

function Stat({
  label,
  value,
  className = "",
}: {
  label: string;
  value: string;
  className?: string;
}) {
  return (
    <div className="bg-white/[0.02] rounded p-2 text-center">
      <div className="text-[10px] text-slate-500">{label}</div>
      <div className={`text-[16px] font-extrabold ${className}`}>{value}</div>
    </div>
  );
}

function Table({
  title,
  empty,
  head,
  rows,
}: {
  title: string;
  empty: string;
  head: string[];
  rows: React.ReactNode[][];
}) {
  return (
    <Card title={title}>
      {rows.length === 0 ? (
        <p className="text-slate-500 m-0">{empty}</p>
      ) : (
        <table className="w-full">
          <thead>
            <tr className="text-left text-slate-500">
              {head.map((h) => (
                <th key={h} className="py-1 pr-3 font-semibold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((cells, i) => (
              <tr key={i} className="border-t border-white/[0.04]">
                {cells.map((cell, j) => (
                  <td key={j} className="py-1 pr-3">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}
