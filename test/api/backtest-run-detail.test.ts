import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { dbMock, loggerMock } = vi.hoisted(() => ({
  dbMock: {
    backtestRun: { findUnique: vi.fn() },
  },
  loggerMock: {
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  },
}));
vi.mock("@/lib/db", () => ({ db: dbMock }));
vi.mock("@/lib/logger", () => loggerMock);

import { GET as getMetrics } from "@/app/api/backtest/runs/[id]/metrics/route";
import { GET as getAttribution } from "@/app/api/backtest/runs/[id]/attribution/route";

const FAKE_RESULT = {
  params: {
    symbols: ["AAA"],
    startDate: "2026-01-01",
    endDate: "2026-01-31",
    startingCapital: 50_000,
  },
  trades: [
    {
      symbol: "AAA",
      entryDate: "2026-01-05T00:00:00.000Z",
      entryPrice: 100,
      exitDate: "2026-01-06T00:00:00.000Z",
      exitPrice: 110,
      shares: 10,
      exitReason: "target",
      pl: 100,
      plPct: 10,
      signalsAtEntry: ["RSI Oversold"],
      scoreAtEntry: 40,
    },
    {
      symbol: "BBB",
      entryDate: "2026-01-10T00:00:00.000Z",
      entryPrice: 50,
      exitDate: "2026-01-11T00:00:00.000Z",
      exitPrice: 45,
      shares: 20,
      exitReason: "stop",
      pl: -100,
      plPct: -10,
      signalsAtEntry: ["MACD Bullish"],
      scoreAtEntry: 20,
    },
  ],
  equityCurve: [
    { date: "2026-01-05", cash: 50000, positionValue: 0, equity: 50000, openPositions: 0 },
    { date: "2026-01-06", cash: 50100, positionValue: 0, equity: 50100, openPositions: 0 },
    { date: "2026-01-11", cash: 50000, positionValue: 0, equity: 50000, openPositions: 0 },
  ],
  summary: {
    symbolsConsidered: 1,
    symbolsWithEnoughHistory: 1,
    tradesCount: 2,
    winningTrades: 1,
    losingTrades: 1,
    startingCapital: 50000,
    endingCapital: 50000,
    totalReturn: 0,
    totalReturnPct: 0,
    cashRemaining: 50000,
  },
};

beforeEach(() => {
  dbMock.backtestRun.findUnique = vi.fn();
  loggerMock.log.error = vi.fn();
  loggerMock.log.warn = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/backtest/runs/[id]/metrics", () => {
  it("returns computed metrics for a persisted run", async () => {
    dbMock.backtestRun.findUnique.mockResolvedValue({
      id: "r1",
      resultJson: JSON.stringify(FAKE_RESULT),
    });
    const res = await getMetrics({} as never, { params: { id: "r1" } });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.runId).toBe("r1");
    expect(body.metrics.tradeCount).toBe(2);
    expect(body.metrics.winRate).toBe(0.5);
    expect(body.metrics.expectancy).toBe(0);
  });

  it("returns 404 when the run doesn't exist", async () => {
    dbMock.backtestRun.findUnique.mockResolvedValue(null);
    const res = await getMetrics({} as never, { params: { id: "gone" } });
    expect(res.status).toBe(404);
  });

  it("returns 400 when the id param is missing/empty", async () => {
    const res = await getMetrics({} as never, { params: { id: "" } });
    expect(res.status).toBe(400);
  });

  it("returns 500 when the stored resultJson is malformed", async () => {
    dbMock.backtestRun.findUnique.mockResolvedValue({
      id: "bad",
      resultJson: "not json",
    });
    const res = await getMetrics({} as never, { params: { id: "bad" } });
    expect(res.status).toBe(500);
    expect(loggerMock.log.warn).toHaveBeenCalledWith(
      "api.backtest",
      "metrics.parse.failure",
      expect.any(Object)
    );
  });

  it("returns 500 when the DB throws", async () => {
    dbMock.backtestRun.findUnique.mockRejectedValue(new Error("db down"));
    const res = await getMetrics({} as never, { params: { id: "r1" } });
    expect(res.status).toBe(500);
    expect(loggerMock.log.error).toHaveBeenCalledWith(
      "api.backtest",
      "metrics.error",
      expect.any(Object)
    );
  });
});

describe("GET /api/backtest/runs/[id]/attribution", () => {
  it("returns attribution + tuner suggestion for a persisted run", async () => {
    dbMock.backtestRun.findUnique.mockResolvedValue({
      id: "r1",
      resultJson: JSON.stringify(FAKE_RESULT),
    });
    const res = await getAttribution({} as never, { params: { id: "r1" } });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.runId).toBe("r1");
    expect(body.attribution).toHaveLength(2);
    // Attribution sort by expectancy desc — RSI Oversold (+100) before MACD (-100).
    expect(body.attribution[0].signal).toBe("RSI Oversold");
    expect(body.attribution[1].signal).toBe("MACD Bullish");
    // Suggestion object present with expected shape.
    expect(body.suggestion).toHaveProperty("suggestions");
    expect(body.suggestion).toHaveProperty("unmappedSignals");
    expect(body.suggestion).toHaveProperty("untouchedKeys");
  });

  it("returns 404 when the run doesn't exist", async () => {
    dbMock.backtestRun.findUnique.mockResolvedValue(null);
    const res = await getAttribution({} as never, { params: { id: "gone" } });
    expect(res.status).toBe(404);
  });

  it("returns 400 when the id param is missing/empty", async () => {
    const res = await getAttribution({} as never, { params: { id: "" } });
    expect(res.status).toBe(400);
  });

  it("returns 500 when the stored resultJson is malformed", async () => {
    dbMock.backtestRun.findUnique.mockResolvedValue({
      id: "bad",
      resultJson: "not json",
    });
    const res = await getAttribution({} as never, { params: { id: "bad" } });
    expect(res.status).toBe(500);
    expect(loggerMock.log.warn).toHaveBeenCalledWith(
      "api.backtest",
      "attribution.parse.failure",
      expect.any(Object)
    );
  });

  it("returns 500 when the DB throws", async () => {
    dbMock.backtestRun.findUnique.mockRejectedValue(new Error("db down"));
    const res = await getAttribution({} as never, { params: { id: "r1" } });
    expect(res.status).toBe(500);
    expect(loggerMock.log.error).toHaveBeenCalledWith(
      "api.backtest",
      "attribution.error",
      expect.any(Object)
    );
  });
});
