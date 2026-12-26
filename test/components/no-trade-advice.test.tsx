// Guard: no page the user trades from may show trade advice.
//
// Around 60 buy and sell signals were tested and none passed (DONE.md,
// Phase 16.2). The old recommendation is still calculated for the backtest
// and the audit log, so it could slip back onto a page by accident. This
// test fails if it does. Remove a word here only once a signal has passed.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { ScannerView } from "@/components/scanner-view";
import { DetailView } from "@/components/detail-view";
import { PortfolioView } from "@/components/portfolio-view";
import { analyzeStock } from "@/lib/analysis";
import { getPositionNotice } from "@/lib/position-notice";
import { useStore, type ScannerStock } from "@/hooks/use-store";
import type { Analysis, HistoricalBar } from "@/types";

const ADVICE =
  /\b(buy|sell|hold|target|take profit|r:r|bounce|pullback likely|reversal|proven|recommend\w*)\b/i;

const RECOMMENDATIONS: Analysis["recommendation"][] = [
  "STRONG BUY",
  "BUY",
  "HOLD",
  "SELL",
  "STRONG SELL",
];

/** 200 days of prices ending in a sharp move, so many readings fire. */
function history(lastWeekPct: number): HistoricalBar[] {
  return Array.from({ length: 200 }, (_, i) => {
    const daysIntoMove = Math.max(0, i - 194);
    const close =
      (100 + (i % 2)) * (1 + (lastWeekPct / 100) * (daysIntoMove / 5));
    return {
      date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      open: close,
      high: close * 1.01,
      low: close * 0.99,
      close,
      volume: i === 199 ? 9_000_000 : 1_000_000,
    };
  });
}

function stock(symbol: string, movePct: number, recommendation: Analysis["recommendation"]): ScannerStock {
  return {
    symbol,
    name: `${symbol} Inc`,
    sector: "Tech",
    analysis: {
      ...analyzeStock(symbol, history(movePct)),
      recommendation,
      compositeScore: movePct < 0 ? 80 : -80,
    },
  };
}

/**
 * All visible text and tooltips, one piece per line. `textContent` would
 * glue neighbouring cells together ("BUY15%") and hide whole words.
 */
function pageText(page: ReactElement): string {
  const { container, unmount } = render(page);
  const pieces: (string | null)[] = [...container.querySelectorAll("[title]")].map(
    (el) => el.getAttribute("title")
  );
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) pieces.push(walker.currentNode.textContent);
  unmount();
  return pieces.join("\n");
}

beforeEach(() => {
  window.localStorage.clear();
  global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 503 }) as any;
  useStore.setState({ portfolio: [], portfolioLoading: false, scannerLoading: false, sectorFilter: "All", sortBy: "lowRisk" });
});

describe("no trade advice on the pages", () => {
  it("the check itself notices advice in neighbouring cells", () => {
    const text = pageText(
      <div>
        <span>BUY</span>
        <span>15%</span>
      </div>
    );
    expect(text).toMatch(ADVICE);
  });

  const stocks = RECOMMENDATIONS.flatMap((recommendation, i) => [
    stock(`D${i}`, -30, recommendation),
    stock(`U${i}`, 30, recommendation),
  ]);

  it.each(["detailed", "compact"])("scanner, %s layout", (mode) => {
    window.localStorage.setItem("scanner-view-mode", mode);
    useStore.setState({ scannerData: stocks });
    const text = pageText(<ScannerView />);
    expect(text).toContain("risk");
    expect(text).not.toMatch(ADVICE);
  });

  it("detail page", () => {
    useStore.setState({ scannerData: stocks });
    for (const { symbol } of stocks) {
      useStore.setState({ selectedSymbol: symbol });
      const text = pageText(<DetailView />);
      expect(text).toContain("CHART READINGS");
      expect(text).not.toMatch(ADVICE);
    }
  });

  it("portfolio page, for a big loss and a big gain", () => {
    useStore.setState({
      portfolio: [60, 150].map((price) => ({
        id: String(price),
        symbol: "AAA",
        name: "AAA Inc",
        shares: 1,
        buyPrice: 100,
        buyDate: "2026-01-01",
        currentPrice: price,
        pl: price - 100,
        plPct: price - 100,
        status: "open" as const,
        notice: getPositionNotice(price, 100) ?? undefined,
      })),
    });
    const text = pageText(<PortfolioView />);
    expect(text).toContain("Down 40.0% since you bought");
    expect(text).toContain("Up 50.0% since you bought");
    expect(text).not.toMatch(ADVICE);
  });
});
