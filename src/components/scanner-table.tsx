"use client";

// Phase 14 — compact mode: a real table.
//
// The previous "compact" mode reused the badge-soup StockCard. It had a
// structural layout bug: right column (recommendation, score, badges, vol,
// timestamp) was always much taller than the left (symbol, name, price),
// so the card had dead space between price and the full-width signals row
// at the bottom.
//
// This component replaces that with a proper table — one row per stock,
// rectangular grid, easy to scan 50 names at a time. It complements the
// labelled-row TradeCard (rich detail per stock) rather than competing
// with it.
//
// Columns: Symbol · Sector · Risk · Swings/yr · Price · Day % · Events
//   - Swings/yr is the number behind the risk label ("—" without a label).
//   - Events counts recent events (earnings, insiders, upgrades). The trade
//     card shows what they are.

import { useStore, type ScannerStock } from "@/hooks/use-store";
import { RiskBadge } from "./risk-label";

interface Props {
  stocks: ScannerStock[];
}

export function ScannerTable({ stocks }: Props) {
  const { setView, setSelectedSymbol, portfolio } = useStore();
  const ownedSet = new Set(portfolio.map((p) => p.symbol));

  if (stocks.length === 0) {
    return (
      <div className="text-center py-12 text-slate-500">
        <div className="text-2xl mb-2">No stocks found</div>
        <div className="text-sm">Try a different filter or search</div>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-white/[0.06] overflow-hidden">
      <table className="w-full text-[11px]">
        <thead>
          <tr className="bg-white/[0.03] text-slate-500 uppercase tracking-wider text-[9px]">
            <th className="text-left px-2 py-1.5 font-semibold">Sym</th>
            <th className="text-left px-2 py-1.5 font-semibold">Sector</th>
            <th className="text-left px-2 py-1.5 font-semibold">Risk</th>
            <th className="text-right px-2 py-1.5 font-semibold">Swings/yr</th>
            <th className="text-right px-2 py-1.5 font-semibold">Price</th>
            <th className="text-right px-2 py-1.5 font-semibold">Day %</th>
            <th className="text-right px-2 py-1.5 font-semibold">Events</th>
          </tr>
        </thead>
        <tbody>
          {stocks.map((stock) => {
            const a = stock.analysis;
            const owned = ownedSet.has(stock.symbol);
            const dayChange = a.dayChange ?? 0;
            const eventCount = a.catalysts?.confidence ?? 0;
            return (
              <tr
                key={stock.symbol}
                onClick={() => {
                  setSelectedSymbol(stock.symbol);
                  setView("detail");
                }}
                className="border-t border-white/[0.04] hover:bg-white/[0.03] cursor-pointer transition-colors"
              >
                <td className="px-2 py-1.5">
                  <span className="font-extrabold">{stock.symbol}</span>
                  {owned && (
                    <span
                      className="ml-1 inline-block px-1 rounded text-[8px] font-bold bg-cyan-500/15 text-cyan-400 tracking-wider align-middle"
                      title="In portfolio"
                    >
                      ●
                    </span>
                  )}
                </td>
                <td className="px-2 py-1.5 text-slate-400">{stock.sector}</td>
                <td className="px-2 py-1.5">
                  <RiskBadge fallRisk={a.fallRisk} />
                </td>
                <td className="px-2 py-1.5 text-right font-mono">
                  {a.fallRisk ? `${a.fallRisk.yearlySwingPct.toFixed(0)}%` : "—"}
                </td>
                <td className="px-2 py-1.5 text-right font-mono">
                  ${(a.price ?? 0).toFixed(2)}
                </td>
                <td
                  className={`px-2 py-1.5 text-right font-mono ${dayChange >= 0 ? "text-emerald-400" : "text-rose-400"}`}
                >
                  {dayChange >= 0 ? "+" : ""}
                  {dayChange.toFixed(1)}%
                </td>
                <td className="px-2 py-1.5 text-right font-mono">
                  {eventCount > 0 ? eventCount : "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
