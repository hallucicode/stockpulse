"use client";

/**
 * Name of a chart reading. One neutral colour for all: these readings did
 * no better than chance in our tests, so none should look like good or bad
 * news.
 */
export function SignalBadge({ label }: { label: string }) {
  return (
    <span className="inline-block px-2 py-0.5 rounded text-[11px] font-semibold border mr-1 mb-1 bg-slate-500/10 border-slate-500/25 text-slate-400">
      {label}
    </span>
  );
}
