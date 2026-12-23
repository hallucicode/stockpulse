import { describe, it, expect, vi, beforeEach } from "vitest";

const { dbMock, loggerMock } = vi.hoisted(() => ({
  dbMock: {
    backtestRun: { findFirst: vi.fn() },
  },
  loggerMock: {
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  },
}));
vi.mock("@/lib/db", () => ({ db: dbMock }));
vi.mock("@/lib/logger", () => loggerMock);

import { GET } from "@/app/api/backtest/tier-expectancy/route";

const FAKE_RESULT = {
  params: {
    symbols: ["AAA"],
    startDate: "2026-01-01",
    endDate: "2026-01-31",
    startingCapital: 50_000,
  },
  trades: [
    // Two STRONG_BUY entries (scoreAtEntry ≥ 40) — one win, one loss.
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
      signalsAtEntry: [],
      scoreAtEntry: 60,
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
      signalsAtEntry: [],
      scoreAtEntry: 45,
    },
    // One BUY entry (15 ≤ score < 40) — a win.
    {
      symbol: "CCC",
      entryDate: "2026-01-15T00:00:00.000Z",
      entryPrice: 20,
      exitDate: "2026-01-16T00:00:00.000Z",
      exitPrice: 22,
      shares: 50,
      exitReason: "target",
      pl: 100,
      plPct: 10,
      signalsAtEntry: [],
      scoreAtEntry: 25,
    },
  ],
  equityCurve: [],
  summary: {
    symbolsConsidered: 3,
    symbolsWithEnoughHistory: 3,
    tradesCount: 3,
    winningTrades: 2,
    losingTrades: 1,
    startingCapital: 50000,
    endingCapital: 50100,
    totalReturn: 100,
    totalReturnPct: 0.2,
    cashRemaining: 50000,
  },
};

beforeEach(() => {
  dbMock.backtestRun.findFirst.mockReset();
});

describe("GET /api/backtest/tier-expectancy", () => {
  it("returns tier expectancy computed from the most-recent run", async () => {
    dbMock.backtestRun.findFirst.mockResolvedValueOnce({
      id: "run-abc",
      startedAt: new Date("2026-06-01T00:00:00.000Z"),
      resultJson: JSON.stringify(FAKE_RESULT),
    });

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.sourceRunId).toBe("run-abc");
    // Two STRONG_BUY trades: one +100, one -100. Expectancy = 0.
    expect(body.tiers.STRONG_BUY.tradeCount).toBe(2);
    expect(body.tiers.STRONG_BUY.expectancy).toBe(0);
    // One BUY trade, a winner.
    expect(body.tiers.BUY.tradeCount).toBe(1);
    expect(body.tiers.BUY.totalPL).toBe(100);
    // Untouched tiers stay at zero.
    expect(body.tiers.HOLD.tradeCount).toBe(0);

    // Most-recent run, and only one made with the current simulator
    // rules: older runs used different fills and aren't comparable.
    expect(dbMock.backtestRun.findFirst).toHaveBeenCalledWith({
      where: {
        paramsJson: { contains: '"engineVersion":2' },
        // Momentum runs don't trade on the scanner's labels.
        NOT: { paramsJson: { contains: '"strategy":"momentum"' } },
      },
      orderBy: { startedAt: "desc" },
    });
  });

  it("returns 404 when no backtest runs exist", async () => {
    dbMock.backtestRun.findFirst.mockResolvedValueOnce(null);
    const res = await GET();
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/No backtest runs/i);
  });

  it("returns 500 when the stored resultJson is malformed", async () => {
    dbMock.backtestRun.findFirst.mockResolvedValueOnce({
      id: "run-broken",
      startedAt: new Date("2026-06-01T00:00:00.000Z"),
      resultJson: "not valid json {",
    });
    const res = await GET();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toMatch(/malformed/i);
    // The parse-failure path logs at warn level, not error, since it's
    // a data-shape problem rather than an infrastructure fault.
    expect(loggerMock.log.warn).toHaveBeenCalled();
  });

  it("returns 500 when the DB query throws", async () => {
    dbMock.backtestRun.findFirst.mockRejectedValueOnce(new Error("db down"));
    const res = await GET();
    expect(res.status).toBe(500);
    expect(loggerMock.log.error).toHaveBeenCalled();
  });
});
