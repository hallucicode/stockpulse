"use client";

// The Low / Medium / High risk label and its explanation. All wording about
// what the label means lives here, so every page says the same thing.

import { FALL_RISK_CONFIG } from "@/lib/config";
import type { FallRisk, FallRiskLevel } from "@/types";

const LEVEL_STYLE: Record<FallRiskLevel, { label: string; className: string }> =
  {
    low: {
      label: "Low risk",
      className: "bg-sky-500/10 border-sky-500/30 text-sky-300",
    },
    medium: {
      label: "Medium risk",
      className: "bg-amber-500/10 border-amber-500/30 text-amber-300",
    },
    high: {
      label: "High risk",
      className: "bg-rose-500/10 border-rose-500/30 text-rose-300",
    },
  };

const LEVELS: FallRiskLevel[] = ["low", "medium", "high"];

export function riskLabelText(fallRisk: FallRisk | undefined): string {
  return fallRisk ? LEVEL_STYLE[fallRisk.level].label : "No risk label";
}

/** "2 to 6 out of 100" */
function observedRate(level: FallRiskLevel): string {
  const [from, to] = FALL_RISK_CONFIG.evidence.fellPer100[level];
  return `${from} to ${to} out of 100`;
}

export function RiskBadge({ fallRisk }: { fallRisk: FallRisk | undefined }) {
  const className = fallRisk
    ? LEVEL_STYLE[fallRisk.level].className
    : "bg-slate-500/10 border-slate-500/25 text-slate-400";
  return (
    <span
      className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold border whitespace-nowrap ${className}`}
    >
      {riskLabelText(fallRisk)}
    </span>
  );
}

/** One or two sentences about this stock, for the detail page. */
export function RiskDetails({ fallRisk }: { fallRisk: FallRisk | undefined }) {
  if (!fallRisk) {
    return (
      <p className="text-[11px] text-slate-400 m-0">
        There isn&apos;t enough price history for a risk label yet. It needs
        about {FALL_RISK_CONFIG.windowDays} trading days.
      </p>
    );
  }
  return (
    <p className="text-[11px] text-slate-400 m-0">
      In past tests, {observedRate(fallRisk.level)} S&amp;P 500 stocks with
      this label fell {FALL_RISK_CONFIG.evidence.fallPct}% or more within three
      months. This stock&apos;s yearly price swings:{" "}
      {fallRisk.yearlySwingPct.toFixed(0)}%.
    </p>
  );
}

/** Shown once above the scanner list. */
export function RiskExplainer() {
  return (
    <section
      aria-label="What the risk label means"
      className="rounded-md border border-white/10 bg-white/[0.02] px-3 py-2 mb-3 text-xs text-slate-400"
    >
      <div className="font-bold text-slate-300 mb-1">
        What the risk label means
      </div>
      <p className="m-0">
        How often S&amp;P 500 stocks fell{" "}
        {FALL_RISK_CONFIG.evidence.fallPct}% or more within three months, in
        past tests ({FALL_RISK_CONFIG.evidence.testedYears}):
      </p>
      <ul className="list-none pl-0 my-1 space-y-0.5">
        {LEVELS.map((level) => (
          <li key={level}>
            <span className="font-bold text-slate-300">
              {LEVEL_STYLE[level].label}
            </span>
            : {observedRate(level)}
          </li>
        ))}
      </ul>
      <p className="m-0">
        The label warns about sharp falls. It can&apos;t tell you whether a
        stock will go up. Companies outside the S&amp;P 500 weren&apos;t tested.
      </p>
    </section>
  );
}
