import Link from "next/link";

interface Tool {
  href: string;
  label: string;
  description: string;
}

const TOOLS: Tool[] = [
  {
    href: "/backtest",
    label: "Backtest",
    description:
      "Walk-forward simulator over stored historical bars. Tabs: Trades, Metrics (Sharpe/Sortino/drawdown), By Signal (per-signal expectancy + weight suggestions).",
  },
  {
    href: "/paper",
    label: "Paper trading",
    description:
      "Follows the momentum strategy from today onwards with pretend money, next to the S&P 500. Shows planned orders, open positions and closed trades.",
  },
  {
    href: "/historical",
    label: "Historical bars",
    description:
      "Manage the historical price database that the backtest reads from. Trigger per-symbol backfills, inspect gaps and coverage.",
  },
  {
    href: "/logs",
    label: "Logs & health",
    description:
      "Structured log stream and per-component health status (fetchers, crons, sources). Filter by component and level.",
  },
];

export default function AdminPage() {
  return (
    <div className="max-w-[900px] mx-auto px-4 py-3 min-h-screen">
      <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
        <div>
          <h1 className="text-lg font-extrabold tracking-tight m-0 text-slate-200">
            Admin
          </h1>
          <p className="text-[10px] text-slate-600 tracking-[2px] uppercase m-0">
            Internal tools
          </p>
        </div>
        <Link
          href="/"
          className="text-xs text-slate-400 hover:text-slate-200 transition-colors"
        >
          ← Back to app
        </Link>
      </div>

      <div className="grid gap-3">
        {TOOLS.map((tool) => (
          <Link
            key={tool.href}
            href={tool.href}
            className="block p-4 rounded-lg border border-slate-700/50 bg-slate-800/30 hover:border-cyan-500/50 hover:bg-slate-800/60 transition-colors"
          >
            <div className="flex items-baseline justify-between gap-3 mb-1">
              <h2 className="text-sm font-semibold text-slate-100 m-0">
                {tool.label}
              </h2>
              <code className="text-[10px] text-slate-500 font-mono">
                {tool.href}
              </code>
            </div>
            <p className="text-xs text-slate-400 m-0 leading-relaxed">
              {tool.description}
            </p>
          </Link>
        ))}
      </div>
    </div>
  );
}
