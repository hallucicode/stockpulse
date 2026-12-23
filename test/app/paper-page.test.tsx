import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import PaperPage from "@/app/paper/page";
import type { PaperOverview } from "@/lib/paper-trading-source";

const OVERVIEW: PaperOverview = {
  startedAt: "2026-01-02T10:00:00.000Z",
  startingCapital: 50_000,
  lastSession: "2026-01-09",
  equity: 48_500,
  returnPct: -3,
  benchmarkReturnPct: 1.2,
  lateSessions: 2,
  orders: [{ symbol: "NEW", signalClose: 12.5, pastYearGainPct: 80 }],
  open: [
    {
      symbol: "HELD",
      entryDate: "2026-01-05",
      entryPrice: 10,
      shares: 100,
      lastClose: 12,
      stopPrice: 8,
      pl: 200,
    },
  ],
  closed: [
    {
      symbol: "SOLD",
      entryDate: "2026-01-05",
      entryPrice: 20,
      exitDate: "2026-01-07",
      exitPrice: 17,
      exitReason: "stop",
      pl: -1_700,
    },
  ],
  equityCurve: [
    { date: "2026-01-08", equity: 50_000 },
    { date: "2026-01-09", equity: 48_500 },
  ],
};

function respondWith(...bodies: { ok?: boolean; body: unknown }[]) {
  const fetchMock = vi.fn();
  for (const { ok = true, body } of bodies) {
    fetchMock.mockResolvedValueOnce({ ok, json: async () => body });
  }
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

afterEach(() => vi.useRealTimers());

describe("PaperPage", () => {
  it("explains the rules, then starts on click", async () => {
    const fetchMock = respondWith(
      { body: { overview: null } },
      { body: { overview: { ...OVERVIEW, lastSession: null } } }
    );
    render(<PaperPage />);
    fireEvent.click(await screen.findByText("Start paper trading"));
    expect(await screen.findByText("Preparing the first plan")).toBeVisible();
    expect(fetchMock.mock.calls[1][1]).toEqual({ method: "POST" });
  });

  it("shows value, comparison, plan, holdings and closed trades", async () => {
    respondWith({ body: { overview: OVERVIEW } });
    render(<PaperPage />);
    expect(await screen.findByText("$48,500")).toBeInTheDocument();
    expect(screen.getByText("-3.0%").className).toMatch(/rose/);
    expect(screen.getByText("+1.2%")).toBeInTheDocument();
    expect(screen.getByText(/2 trading day\(s\) were filled in late/)).toBeInTheDocument();
    expect(screen.getByText("NEW")).toBeInTheDocument();
    expect(screen.getByText("+$200").className).toMatch(/emerald/);
    expect(screen.getByText("-$1,700")).toBeInTheDocument();
    expect(screen.getByText("Stop hit")).toBeInTheDocument();
  });

  it("explains empty lists, and shows a dash before there is a comparison", async () => {
    respondWith({
      body: {
        overview: {
          ...OVERVIEW,
          benchmarkReturnPct: null,
          lateSessions: 0,
          orders: [],
          open: [],
          closed: [],
          equityCurve: OVERVIEW.equityCurve.slice(0, 1),
        },
      },
    });
    render(<PaperPage />);
    expect(await screen.findByText(/otherwise waits in cash/)).toBeInTheDocument();
    expect(screen.getByText("No open positions.")).toBeInTheDocument();
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.queryByText(/filled in late/)).toBeNull();
    expect(screen.queryByText("Account value over time")).toBeNull();
  });

  it("says when there is no room for more stocks", async () => {
    const open = Array.from({ length: 10 }, (_, i) => ({
      ...OVERVIEW.open[0],
      symbol: `S${i}`,
    }));
    respondWith({ body: { overview: { ...OVERVIEW, open, orders: [] } } });
    render(<PaperPage />);
    expect(await screen.findByText(/all 10 places are taken/)).toBeInTheDocument();
  });

  it("shows the server's explanation on failure and recovers on the next poll", async () => {
    vi.useFakeTimers();
    respondWith(
      { ok: false, body: { error: "run 'npm run db:push'" } },
      { body: { overview: OVERVIEW } }
    );
    render(<PaperPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole("alert")).toHaveTextContent("db:push");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("$48,500")).toBeInTheDocument();
  });
});
