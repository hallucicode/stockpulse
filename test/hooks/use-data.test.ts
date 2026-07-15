import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useDataFetcher, executeBuy, executeSell, executeRemove } from "@/hooks/use-data";
import { useStore } from "@/hooks/use-store";

function mockResponse(json: any, ok = true, status = ok ? 200 : 500) {
  return { ok, status, json: async () => json };
}

describe("useDataFetcher", () => {
  beforeEach(() => {
    useStore.setState({
      view: "scanner",
      scannerData: [],
      scannerLoading: true,
      scannerLastUpdated: null,
      portfolio: [],
      portfolioLoading: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("fetches scanner & portfolio on mount, populates store", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/scanner") {
        return Promise.resolve(
          mockResponse({ stocks: [{ symbol: "A" }], lastUpdated: "T" })
        );
      }
      if (url === "/api/backtest/tier-expectancy") {
        return Promise.resolve(mockResponse({ error: "none" }, false, 404));
      }
      return Promise.resolve(mockResponse([{ id: "p1" }]));
    });
    global.fetch = fetchMock as any;

    renderHook(() => useDataFetcher());
    await waitFor(() => {
      expect(useStore.getState().scannerData.length).toBe(1);
      expect(useStore.getState().portfolio.length).toBe(1);
    });
    expect(useStore.getState().scannerLastUpdated).toBe("T");
  });

  it("fetches tier expectancy on mount and populates the store", async () => {
    const tiersPayload = {
      tiers: {
        STRONG_BUY: {
          tradeCount: 10,
          winRate: 0.4,
          expectancy: -47,
          avgWin: 100,
          avgLoss: -80,
          totalPL: -470,
        },
        BUY: {
          tradeCount: 5,
          winRate: 0.6,
          expectancy: 20,
          avgWin: 80,
          avgLoss: -40,
          totalPL: 100,
        },
        HOLD: { tradeCount: 0, winRate: NaN, expectancy: 0, avgWin: 0, avgLoss: 0, totalPL: 0 },
        SELL: { tradeCount: 0, winRate: NaN, expectancy: 0, avgWin: 0, avgLoss: 0, totalPL: 0 },
        STRONG_SELL: { tradeCount: 0, winRate: NaN, expectancy: 0, avgWin: 0, avgLoss: 0, totalPL: 0 },
      },
      sourceRunId: "run-xyz",
    };
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/scanner")
        return Promise.resolve(mockResponse({ stocks: [] }));
      if (url === "/api/backtest/tier-expectancy")
        return Promise.resolve(mockResponse(tiersPayload));
      return Promise.resolve(mockResponse([]));
    });
    global.fetch = fetchMock as any;

    renderHook(() => useDataFetcher());
    await waitFor(() => {
      expect(useStore.getState().tierExpectancy).not.toBeNull();
    });
    const s = useStore.getState();
    expect(s.tierExpectancy?.STRONG_BUY.expectancy).toBe(-47);
    expect(s.tierExpectancySourceRunId).toBe("run-xyz");
  });

  it("leaves tier expectancy null when the API returns 404 (no runs yet)", async () => {
    useStore.setState({
      tierExpectancy: {
        STRONG_BUY: { tradeCount: 1, winRate: 1, expectancy: 10, avgWin: 10, avgLoss: 0, totalPL: 10 },
        BUY: { tradeCount: 0, winRate: NaN, expectancy: 0, avgWin: 0, avgLoss: 0, totalPL: 0 },
        HOLD: { tradeCount: 0, winRate: NaN, expectancy: 0, avgWin: 0, avgLoss: 0, totalPL: 0 },
        SELL: { tradeCount: 0, winRate: NaN, expectancy: 0, avgWin: 0, avgLoss: 0, totalPL: 0 },
        STRONG_SELL: { tradeCount: 0, winRate: NaN, expectancy: 0, avgWin: 0, avgLoss: 0, totalPL: 0 },
      },
      tierExpectancySourceRunId: "stale-run",
    });
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/scanner")
        return Promise.resolve(mockResponse({ stocks: [] }));
      if (url === "/api/backtest/tier-expectancy")
        return Promise.resolve(mockResponse({ error: "none" }, false, 404));
      return Promise.resolve(mockResponse([]));
    });
    global.fetch = fetchMock as any;

    renderHook(() => useDataFetcher());
    await waitFor(() => {
      expect(useStore.getState().tierExpectancy).toBeNull();
    });
    expect(useStore.getState().tierExpectancySourceRunId).toBeNull();
  });

  it("handles legacy array shape from scanner", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/scanner")
        return Promise.resolve(mockResponse([{ symbol: "Z" }]));
      return Promise.resolve(mockResponse([]));
    });
    global.fetch = fetchMock as any;

    renderHook(() => useDataFetcher());
    await waitFor(() => {
      expect(useStore.getState().scannerData.length).toBe(1);
    });
  });

  it("handles non-ok responses by stopping loading and logs warning", async () => {
    const { setLoggerSink, resetLoggerSink } = await import("@/lib/logger");
    const sink = vi.fn();
    setLoggerSink(sink);

    const fetchMock = vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) });
    global.fetch = fetchMock as any;

    renderHook(() => useDataFetcher());
    await waitFor(() => {
      expect(useStore.getState().scannerLoading).toBe(false);
      expect(useStore.getState().portfolioLoading).toBe(false);
    });
    expect(sink).toHaveBeenCalledWith(
      expect.objectContaining({ level: "warn" })
    );
    resetLoggerSink();
  });

  it("polls every 30s", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/scanner")
        return Promise.resolve(mockResponse({ stocks: [] }));
      if (url === "/api/backtest/tier-expectancy")
        return Promise.resolve(mockResponse({ error: "none" }, false, 404));
      return Promise.resolve(mockResponse([]));
    });
    global.fetch = fetchMock as any;

    renderHook(() => useDataFetcher());
    // Initial 3 fetches (scanner + portfolio + tier-expectancy).
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const initialCount = fetchMock.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    // Poll adds scanner + portfolio again but NOT tier-expectancy —
    // that's fetched once on mount only.
    expect(fetchMock.mock.calls.length).toBe(initialCount + 2);
    const polledUrls = fetchMock.mock.calls
      .slice(initialCount)
      .map((c) => c[0]);
    expect(polledUrls).not.toContain("/api/backtest/tier-expectancy");
  });
});

describe("trade actions", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("executeBuy posts to /api/trade and returns json", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ id: "p" }) });
    global.fetch = fetchMock as any;
    const r = await executeBuy("AAA", 1, 10);
    expect(r).toEqual({ id: "p" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/trade");
    expect(JSON.parse(init.body).action).toBe("buy");
  });

  it("executeBuy throws on non-ok", async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false }) as any;
    await expect(executeBuy("X", 1, 1)).rejects.toThrow("Buy failed");
  });

  it("executeSell sends sell action", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    global.fetch = fetchMock as any;
    const r = await executeSell("p1");
    expect(r).toEqual({ ok: true });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).action).toBe("sell");
  });

  it("executeSell throws on non-ok", async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false }) as any;
    await expect(executeSell("p")).rejects.toThrow("Sell failed");
  });

  it("executeRemove sends remove action", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    global.fetch = fetchMock as any;
    const r = await executeRemove("p2");
    expect(r).toEqual({ ok: true });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).action).toBe("remove");
  });

  it("executeRemove throws on non-ok", async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false }) as any;
    await expect(executeRemove("p")).rejects.toThrow("Remove failed");
  });
});
