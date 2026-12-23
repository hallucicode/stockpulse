import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import BacktestPage from "@/app/backtest/page";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { toast } from "sonner";

function ndjsonStreamResponse(events: unknown[]): unknown {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const e of events) {
        controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
      }
      controller.close();
    },
  });
  return { ok: true, status: 200, body: stream };
}

const TRADE = {
  symbol: "AAPL",
  entryDate: "2026-01-15T00:00:00.000Z",
  entryPrice: 180.5,
  exitDate: "2026-02-10T00:00:00.000Z",
  exitPrice: 195.2,
  shares: 50,
  exitReason: "target" as const,
  pl: 735,
  plPct: 8.14,
  signalsAtEntry: ["RSI Oversold"],
  scoreAtEntry: 65,
};

const FULL_RESULT = {
  trades: [TRADE],
  equityCurve: [{ date: "2026-01-15", equity: 50_000 }],
  summary: {
    symbolsConsidered: 1,
    symbolsWithEnoughHistory: 1,
    tradesCount: 1,
    winningTrades: 1,
    losingTrades: 0,
    startingCapital: 50_000,
    endingCapital: 50_735,
    totalReturn: 735,
    totalReturnPct: 1.47,
    cashRemaining: 50_735,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("BacktestPage", () => {
  it("renders the form with date inputs + survivorship banner", () => {
    render(<BacktestPage />);
    expect(screen.getByText(/Backtest$/)).toBeInTheDocument();
    expect(screen.getByText(/Survivorship bias/)).toBeInTheDocument();
    expect(screen.getByText("Run backtest")).toBeInTheDocument();
    expect(screen.getByText(/Start date/)).toBeInTheDocument();
    expect(screen.getByText(/End date/)).toBeInTheDocument();
  });

  it("renders the filter section with all three filter knobs", () => {
    render(<BacktestPage />);
    expect(screen.getByText(/Signal filters/)).toBeInTheDocument();
    expect(screen.getByText(/Min composite score/)).toBeInTheDocument();
    expect(screen.getByText(/Min avg dollar volume/)).toBeInTheDocument();
    expect(screen.getByText(/Min R:R/)).toBeInTheDocument();
  });

  it("sends filter values in the POST body when filters are on", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      ndjsonStreamResponse([
        { kind: "start" },
        {
          kind: "done",
          runId: "r0",
          result: { ...FULL_RESULT, trades: [], summary: { ...FULL_RESULT.summary, tradesCount: 0 } },
        },
      ])
    );
    global.fetch = fetchSpy as unknown as typeof fetch;
    render(<BacktestPage />);
    fireEvent.click(screen.getByText("Run backtest"));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    const init = fetchSpy.mock.calls[0][1] as RequestInit;
    const body = JSON.parse(init.body as string);
    expect(body.filters).toEqual({
      minScore: 40,
      minAvgDollarVolume: 20_000_000,
      minRiskReward: 2.5,
    });
  });

  it("momentum hides the score filters, posts the strategy and shows the S&P 500", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      ndjsonStreamResponse([
        {
          kind: "done",
          runId: "r0",
          result: {
            ...FULL_RESULT,
            summary: { ...FULL_RESULT.summary, benchmarkReturnPct: -3.5 },
          },
        },
      ])
    );
    global.fetch = fetchSpy as unknown as typeof fetch;
    render(<BacktestPage />);
    fireEvent.change(screen.getByLabelText(/Strategy/), {
      target: { value: "momentum" },
    });
    expect(screen.queryByText(/Min composite score/)).toBeNull();
    expect(screen.queryByText(/Min R:R/)).toBeNull();
    expect(screen.getByText(/The scanner does not use this/)).toBeInTheDocument();

    fireEvent.click(screen.getByText("Run backtest"));
    await waitFor(() =>
      expect(screen.getByText(/S&P 500: -3\.50%/)).toBeInTheDocument()
    );
    const init = fetchSpy.mock.calls[0][1] as RequestInit;
    const body = JSON.parse(init.body as string);
    expect(body.strategy).toBe("momentum");
    expect(body.filters).toEqual({ minAvgDollarVolume: 20_000_000 });
  });

  it("clicking Run streams progress then renders summary card + trade table", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      ndjsonStreamResponse([
        {
          kind: "start",
          startDate: "2026-01-01",
          endDate: "2026-02-28",
          startingCapital: 50_000,
        },
        {
          kind: "progress",
          day: 1,
          totalDays: 3,
          date: "2026-01-05",
          equity: 50_000,
          openPositions: 0,
          tradesClosed: 0,
        },
        {
          kind: "progress",
          day: 2,
          totalDays: 3,
          date: "2026-01-06",
          equity: 50_100,
          openPositions: 1,
          tradesClosed: 0,
        },
        {
          kind: "progress",
          day: 3,
          totalDays: 3,
          date: "2026-01-07",
          equity: 50_735,
          openPositions: 0,
          tradesClosed: 1,
        },
        { kind: "done", runId: "run-1", result: FULL_RESULT },
      ])
    ) as unknown as typeof fetch;

    render(<BacktestPage />);
    fireEvent.click(screen.getByText("Run backtest"));

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringMatching(/Backtest done: 1 trades, return 1\.47%/)
      );
    });

    // Summary card
    expect(screen.getByText(/\+1\.47%/)).toBeInTheDocument();
    // P&L appears in both the summary card and the trade row.
    expect(screen.getAllByText(/\+\$735/).length).toBeGreaterThanOrEqual(1);
    // Trade row
    expect(screen.getByText("AAPL")).toBeInTheDocument();
    expect(screen.getByText(/target/i)).toBeInTheDocument();
  });

  it("emits an error toast on stream error", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      ndjsonStreamResponse([
        { kind: "start" },
        { kind: "error", message: "DB exploded" },
      ])
    ) as unknown as typeof fetch;
    render(<BacktestPage />);
    fireEvent.click(screen.getByText("Run backtest"));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("DB exploded");
    });
  });

  it("emits an error toast when stream ends without a done event", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      ndjsonStreamResponse([{ kind: "start" }])
    ) as unknown as typeof fetch;
    render(<BacktestPage />);
    fireEvent.click(screen.getByText("Run backtest"));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/no result received/)
      );
    });
  });

  it("surfaces a 400 from the API as a toast", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: "Invalid 'startDate'" }),
    }) as unknown as typeof fetch;
    render(<BacktestPage />);
    fireEvent.click(screen.getByText("Run backtest"));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Invalid 'startDate'");
    });
  });

  it("shows 'No trades generated' note when result is empty", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      ndjsonStreamResponse([
        { kind: "start" },
        {
          kind: "done",
          runId: "r0",
          result: {
            ...FULL_RESULT,
            trades: [],
            summary: { ...FULL_RESULT.summary, tradesCount: 0 },
          },
        },
      ])
    ) as unknown as typeof fetch;
    render(<BacktestPage />);
    fireEvent.click(screen.getByText("Run backtest"));
    await waitFor(() => {
      expect(screen.getByText(/No trades generated/)).toBeInTheDocument();
    });
  });

  it("paginates when trades > 25", async () => {
    const trades = Array.from({ length: 30 }, (_, i) => ({
      ...TRADE,
      symbol: `S${i.toString().padStart(2, "0")}`,
    }));
    global.fetch = vi.fn().mockResolvedValue(
      ndjsonStreamResponse([
        { kind: "start" },
        {
          kind: "done",
          runId: "r0",
          result: {
            ...FULL_RESULT,
            trades,
            summary: { ...FULL_RESULT.summary, tradesCount: 30 },
          },
        },
      ])
    ) as unknown as typeof fetch;
    render(<BacktestPage />);
    fireEvent.click(screen.getByText("Run backtest"));
    await waitFor(() =>
      expect(screen.getByText(/Page 1 of 2/)).toBeInTheDocument()
    );
    fireEvent.click(screen.getByText("Next"));
    expect(screen.getByText(/Page 2 of 2/)).toBeInTheDocument();
  });

  // Phase 15c: tabs + Metrics tab + By Signal tab + Suggest weights modal.
  describe("15c tabs", () => {
    const FAKE_METRICS = {
      totalReturn: -0.211,
      cagr: -0.28,
      windowDays: 190,
      sharpe: -1.83,
      sortino: -1.4,
      calmar: 0.5,
      maxDrawdown: 0.27,
      longestDrawdownDays: 45,
      timeUnderwater: 0.6,
      winRate: 0.231,
      profitFactor: 0.85,
      expectancy: -50.74,
      avgWin: 269.12,
      avgLoss: -147.89,
      tradeCount: 208,
    };

    const FAKE_ATTRIBUTION = {
      runId: "r0",
      attribution: [
        {
          signal: "Capitulation Volume",
          tradeCount: 12,
          winRate: 0.417,
          avgPL: 15.2,
          totalPL: 182.4,
          expectancy: 6.53,
          avgWin: 120,
          avgLoss: -75,
        },
        {
          signal: "RSI Oversold",
          tradeCount: 49,
          winRate: 0.143,
          avgPL: -80,
          totalPL: -3920,
          expectancy: -96.31,
          avgWin: 200,
          avgLoss: -145,
        },
      ],
      suggestion: {
        suggestions: [
          {
            weightKey: "rsiOversold",
            signal: "RSI Oversold",
            oldWeight: 30,
            newWeight: 0,
            delta: -30,
            expectancy: -96.31,
            tradeCount: 49,
            reason:
              "strongly -EV: expectancy=$-96.31/trade (< $-20) → zero out",
          },
          {
            weightKey: "capitulationVolume",
            signal: "Capitulation Volume",
            oldWeight: 15,
            newWeight: 15,
            delta: 0,
            expectancy: 6.53,
            tradeCount: 12,
            reason: "+EV: expectancy=+$6.53/trade over 12 trades → boost",
          },
        ],
        unmappedSignals: ["Some Unknown Signal"],
        untouchedKeys: ["weeklyDipThreshold"],
      },
    };

    /** Set up a fetch mock that:
     *   - streams a done event for POST /api/backtest/run
     *   - returns FAKE_METRICS or FAKE_ATTRIBUTION for the GET endpoints
     */
    function setupFetch(overrides: {
      metrics?: unknown;
      attribution?: unknown;
      metricsFail?: boolean;
      attributionFail?: boolean;
    } = {}) {
      global.fetch = vi.fn().mockImplementation((url: string) => {
        if (url.includes("/api/backtest/run") && !url.includes("/runs/")) {
          return Promise.resolve(
            ndjsonStreamResponse([
              { kind: "start" },
              { kind: "done", runId: "r0", result: FULL_RESULT },
            ])
          );
        }
        if (url.includes("/metrics")) {
          if (overrides.metricsFail) {
            return Promise.resolve({ ok: false, status: 500 });
          }
          return Promise.resolve({
            ok: true,
            json: async () => ({
              runId: "r0",
              metrics: overrides.metrics ?? FAKE_METRICS,
            }),
          });
        }
        if (url.includes("/attribution")) {
          if (overrides.attributionFail) {
            return Promise.resolve({ ok: false, status: 500 });
          }
          return Promise.resolve({
            ok: true,
            json: async () =>
              overrides.attribution ?? FAKE_ATTRIBUTION,
          });
        }
        return Promise.resolve({ ok: false, status: 404 });
      }) as unknown as typeof fetch;
    }

    it("renders tab bar after run completes", async () => {
      setupFetch();
      render(<BacktestPage />);
      fireEvent.click(screen.getByText("Run backtest"));
      // "Trades" is also a summary-card label, so target the tab bar
      // via the sibling tab labels which are unambiguous.
      await waitFor(() =>
        expect(screen.getByText("By Signal")).toBeInTheDocument()
      );
      expect(screen.getByText("Metrics")).toBeInTheDocument();
      // Both a summary-card "Trades" and a tab-bar "Trades" render, so
      // getAllByText should find at least two.
      expect(screen.getAllByText("Trades").length).toBeGreaterThanOrEqual(2);
    });

    it("Metrics tab fetches + renders metrics grid", async () => {
      setupFetch();
      render(<BacktestPage />);
      fireEvent.click(screen.getByText("Run backtest"));
      await waitFor(() => expect(screen.getByText("Metrics")).toBeInTheDocument());
      fireEvent.click(screen.getByText("Metrics"));
      // Await one of the specific metric labels/values.
      await waitFor(() => {
        expect(screen.getByText("Sharpe")).toBeInTheDocument();
        expect(screen.getByText("-1.83")).toBeInTheDocument();
        expect(screen.getByText("Expectancy / trade")).toBeInTheDocument();
      });
    });

    it("Metrics tab shows loading state before response", async () => {
      let resolve: (v: unknown) => void = () => {};
      const pending = new Promise((r) => (resolve = r));
      global.fetch = vi.fn().mockImplementation((url: string) => {
        if (url.includes("/api/backtest/run") && !url.includes("/runs/")) {
          return Promise.resolve(
            ndjsonStreamResponse([
              { kind: "start" },
              { kind: "done", runId: "r0", result: FULL_RESULT },
            ])
          );
        }
        if (url.includes("/metrics")) return pending;
        return Promise.resolve({ ok: false, status: 404 });
      }) as unknown as typeof fetch;
      render(<BacktestPage />);
      fireEvent.click(screen.getByText("Run backtest"));
      await waitFor(() => screen.getByText("Metrics"));
      fireEvent.click(screen.getByText("Metrics"));
      expect(await screen.findByText(/Loading metrics/)).toBeInTheDocument();
      resolve({
        ok: true,
        json: async () => ({ metrics: FAKE_METRICS }),
      });
    });

    it("Metrics tab is resilient to fetch failure (silently swallows)", async () => {
      setupFetch({ metricsFail: true });
      render(<BacktestPage />);
      fireEvent.click(screen.getByText("Run backtest"));
      await waitFor(() => screen.getByText("Metrics"));
      fireEvent.click(screen.getByText("Metrics"));
      // Loading state should stay because metrics never populated.
      await waitFor(() =>
        expect(screen.getByText(/Loading metrics/)).toBeInTheDocument()
      );
    });

    it("By Signal tab fetches + renders attribution table", async () => {
      setupFetch();
      render(<BacktestPage />);
      fireEvent.click(screen.getByText("Run backtest"));
      await waitFor(() => screen.getByText("By Signal"));
      fireEvent.click(screen.getByText("By Signal"));
      await waitFor(() => {
        expect(screen.getByText("Capitulation Volume")).toBeInTheDocument();
        expect(screen.getByText("RSI Oversold")).toBeInTheDocument();
        expect(screen.getByText("Suggest weights")).toBeInTheDocument();
      });
    });

    it("By Signal tab shows loading state before response", async () => {
      let resolve: (v: unknown) => void = () => {};
      const pending = new Promise((r) => (resolve = r));
      global.fetch = vi.fn().mockImplementation((url: string) => {
        if (url.includes("/api/backtest/run") && !url.includes("/runs/")) {
          return Promise.resolve(
            ndjsonStreamResponse([
              { kind: "start" },
              { kind: "done", runId: "r0", result: FULL_RESULT },
            ])
          );
        }
        if (url.includes("/attribution")) return pending;
        return Promise.resolve({ ok: false, status: 404 });
      }) as unknown as typeof fetch;
      render(<BacktestPage />);
      fireEvent.click(screen.getByText("Run backtest"));
      await waitFor(() => screen.getByText("By Signal"));
      fireEvent.click(screen.getByText("By Signal"));
      expect(
        await screen.findByText(/Loading attribution/)
      ).toBeInTheDocument();
      resolve({ ok: true, json: async () => FAKE_ATTRIBUTION });
    });

    it("By Signal tab shows empty state when attribution is empty", async () => {
      setupFetch({
        attribution: {
          runId: "r0",
          attribution: [],
          suggestion: {
            suggestions: [],
            unmappedSignals: [],
            untouchedKeys: [],
          },
        },
      });
      render(<BacktestPage />);
      fireEvent.click(screen.getByText("Run backtest"));
      await waitFor(() => screen.getByText("By Signal"));
      fireEvent.click(screen.getByText("By Signal"));
      await waitFor(() => {
        expect(
          screen.getByText(/No signals attributed/)
        ).toBeInTheDocument();
      });
    });

    it("Suggest weights modal opens + shows the diff + closes on click-outside", async () => {
      setupFetch();
      render(<BacktestPage />);
      fireEvent.click(screen.getByText("Run backtest"));
      await waitFor(() => screen.getByText("By Signal"));
      fireEvent.click(screen.getByText("By Signal"));
      await waitFor(() => screen.getByText("Suggest weights"));
      fireEvent.click(screen.getByText("Suggest weights"));
      expect(
        screen.getByText(/Suggested weight changes/)
      ).toBeInTheDocument();
      // Table shows both suggestions.
      expect(screen.getAllByText("RSI Oversold").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Capitulation Volume").length).toBeGreaterThan(0);
      // Unmapped signal warning present.
      expect(
        screen.getByText(/Unmapped signal labels/)
      ).toBeInTheDocument();
      // Close via the Close button.
      fireEvent.click(screen.getByText("Close"));
      await waitFor(() => {
        expect(
          screen.queryByText(/Suggested weight changes/)
        ).toBeNull();
      });
    });

    it("Suggest weights modal closes on backdrop click", async () => {
      setupFetch();
      render(<BacktestPage />);
      fireEvent.click(screen.getByText("Run backtest"));
      await waitFor(() => screen.getByText("By Signal"));
      fireEvent.click(screen.getByText("By Signal"));
      await waitFor(() => screen.getByText("Suggest weights"));
      fireEvent.click(screen.getByText("Suggest weights"));
      const backdrop = screen
        .getByText(/Suggested weight changes/)
        .closest("div[class*='fixed inset-0']");
      expect(backdrop).not.toBeNull();
      fireEvent.click(backdrop!);
      await waitFor(() => {
        expect(
          screen.queryByText(/Suggested weight changes/)
        ).toBeNull();
      });
    });

    it("Suggest weights modal shows empty state when no suggestions", async () => {
      setupFetch({
        attribution: {
          runId: "r0",
          attribution: FAKE_ATTRIBUTION.attribution,
          suggestion: {
            suggestions: [],
            unmappedSignals: [],
            untouchedKeys: [],
          },
        },
      });
      render(<BacktestPage />);
      fireEvent.click(screen.getByText("Run backtest"));
      await waitFor(() => screen.getByText("By Signal"));
      fireEvent.click(screen.getByText("By Signal"));
      await waitFor(() => screen.getByText("Suggest weights"));
      fireEvent.click(screen.getByText("Suggest weights"));
      expect(
        screen.getByText(/No signals had enough sample size/)
      ).toBeInTheDocument();
    });

    it("Copy to clipboard writes the patch and toasts success", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, { clipboard: { writeText } });
      setupFetch();
      render(<BacktestPage />);
      fireEvent.click(screen.getByText("Run backtest"));
      await waitFor(() => screen.getByText("By Signal"));
      fireEvent.click(screen.getByText("By Signal"));
      await waitFor(() => screen.getByText("Suggest weights"));
      fireEvent.click(screen.getByText("Suggest weights"));
      fireEvent.click(screen.getByText("Copy to clipboard"));
      await waitFor(() => {
        expect(writeText).toHaveBeenCalledTimes(1);
        expect(toast.success).toHaveBeenCalledWith(
          expect.stringMatching(/Copied to clipboard/)
        );
      });
      const written = writeText.mock.calls[0][0] as string;
      expect(written).toMatch(/rsiOversold: 0/);
      expect(written).toMatch(/was 30/);
    });

    it("Copy to clipboard failure toasts an error", async () => {
      const writeText = vi.fn().mockRejectedValue(new Error("denied"));
      Object.assign(navigator, { clipboard: { writeText } });
      setupFetch();
      render(<BacktestPage />);
      fireEvent.click(screen.getByText("Run backtest"));
      await waitFor(() => screen.getByText("By Signal"));
      fireEvent.click(screen.getByText("By Signal"));
      await waitFor(() => screen.getByText("Suggest weights"));
      fireEvent.click(screen.getByText("Suggest weights"));
      fireEvent.click(screen.getByText("Copy to clipboard"));
      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith("Copy failed");
      });
    });

    it("Trades tab hides the No-trades banner when result has trades", async () => {
      setupFetch();
      render(<BacktestPage />);
      fireEvent.click(screen.getByText("Run backtest"));
      await waitFor(() => screen.getByText("By Signal"));
      // Trades tab is default; sanity check we don't accidentally show the
      // empty-state note when trades exist.
      expect(screen.queryByText(/No trades generated/)).toBeNull();
    });
  });
});
