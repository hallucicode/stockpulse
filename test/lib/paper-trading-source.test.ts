import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoricalBar } from "@/types";

// A tiny in-memory database: these tests check what ends up stored after
// several days, not which database calls were made.
type Row = Record<string, unknown>;
const { store, dbMock, marketMock, logMock } = vi.hoisted(() => {
  const store = {
    account: null as Row | null,
    trades: [] as Row[],
    points: [] as Row[],
    watchlist: [] as { symbol: string; addedAt: Date }[],
  };
  const dbMock = {
    paperAccount: {
      findUnique: async () => store.account && { ...store.account },
      create: async ({ data }: { data: Row }) => {
        store.account = {
          lastSession: null,
          ordersJson: "[]",
          createdAt: new Date("2026-01-01T00:00:00Z"),
          ...data,
        };
      },
      update: async ({ data }: { data: Row }) => {
        Object.assign(store.account!, data);
      },
    },
    paperTrade: {
      findMany: async ({ where }: { where: Row }) =>
        store.trades
          .filter((t) => !where.status || t.status === where.status)
          .map((t) => ({ ...t })),
      upsert: async (arg: { where: Row; create: Row; update: Row }) => {
        const key = arg.where.strategy_symbol_entryDate as Row;
        const row = store.trades.find(
          (t) => t.symbol === key.symbol && t.entryDate === key.entryDate
        );
        if (row) Object.assign(row, arg.update);
        else {
          const empty = { exitDate: null, exitPrice: null, exitReason: null };
          store.trades.push({ ...empty, pl: null, ...arg.create });
        }
      },
    },
    paperEquityPoint: {
      findMany: async () => store.points,
      create: async ({ data }: { data: Row }) => {
        store.points.push({ recordedAt: new Date(), ...data });
      },
    },
    watchlistStock: { findMany: async () => store.watchlist },
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };
  return {
    store,
    dbMock,
    marketMock: { getHistory: vi.fn() },
    logMock: { log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } },
  };
});
vi.mock("@/lib/db", () => ({ db: dbMock }));
vi.mock("@/lib/market-data", () => marketMock);
vi.mock("@/lib/logger", () => logMock);
vi.mock("@/lib/throttle", () => ({ sleep: async () => {} }));

import { runBacktest } from "@/lib/backtest";
import {
  advancePaperTrading,
  getPaperOverview,
  startPaperTrading,
} from "@/lib/paper-trading-source";

const DAYS = 340;
const START = Date.UTC(2025, 0, 1);
const dayOf = (i: number) =>
  new Date(START + i * 86_400_000).toISOString().slice(0, 10);
/** Late evening in New York on day `i`, when that day is final. */
const eveningOf = (i: number) => new Date(`${dayOf(i + 1)}T03:00:00Z`);

/** A wavy uptrend, so that some trades are stopped out and others expire. */
function series(dailyPct: number, wave: number): HistoricalBar[] {
  return Array.from({ length: DAYS }, (_, i) => {
    const close =
      100 * (1 + dailyPct / 100) ** i * (1 + wave * Math.sin(i / 6));
    return {
      date: dayOf(i),
      open: close * 0.998,
      high: close * 1.01,
      low: close * 0.985,
      close,
      volume: 5_000_000,
    };
  });
}

let bars: Record<string, HistoricalBar[]>;

beforeEach(() => {
  vi.clearAllMocks();
  bars = {
    SPY: series(0.05, 0),
    AAA: series(0.3, 0.02),
    BBB: series(0.2, 0.12),
    CCC: series(-0.1, 0),
  };
  store.account = null;
  store.trades = [];
  store.points = [];
  store.watchlist = ["AAA", "BBB", "CCC", "ES=F"].map((symbol) => ({
    symbol,
    addedAt: new Date("2024-01-01"),
  }));
  marketMock.getHistory.mockImplementation(
    async (symbol: string) => bars[symbol] ?? []
  );
});

/** Let the data source know only prices up to day `i`, then advance. */
async function advanceOn(i: number) {
  marketMock.getHistory.mockImplementation(async (symbol: string) =>
    (bars[symbol] ?? []).slice(0, i + 1)
  );
  return advancePaperTrading(eveningOf(i));
}

describe("starting", () => {
  it("does nothing before the account is opened", async () => {
    expect(await advanceOn(280)).toBe("not-started");
    expect(await getPaperOverview()).toBeNull();
  });

  it("opens one account only, and plans without inventing past trades", async () => {
    expect(await startPaperTrading()).toBe(true);
    expect(await startPaperTrading()).toBe(false);
    expect((await getPaperOverview())?.lastSession).toBeNull();

    expect(await advanceOn(280)).toBe("advanced");
    const overview = (await getPaperOverview())!;
    expect(overview.lastSession).toBe(dayOf(280));
    expect(overview.equity).toBe(50_000);
    expect(overview.benchmarkReturnPct).toBeNull();
    expect(overview.open).toEqual([]);
    // Rising stocks, best past year first; the falling one is left out.
    expect(overview.orders.map((o) => o.symbol)).toEqual(["AAA", "BBB"]);
    expect(overview.orders[0].pastYearGainPct).toBeGreaterThan(0);
  });
});

describe("following the strategy", () => {
  it("matches the backtest exactly, even when the app skips days", async () => {
    await startPaperTrading();
    for (const i of [280, 281, 285, 286, 300, 301, 320, 339]) {
      expect(await advanceOn(i)).toBe("advanced");
    }
    const backtest = await runBacktest(
      {
        symbols: ["AAA", "BBB", "CCC"],
        startDate: dayOf(280),
        endDate: dayOf(339),
        startingCapital: 50_000,
        strategy: "momentum",
        filters: { minAvgDollarVolume: 20_000_000 },
      },
      bars
    );
    const overview = (await getPaperOverview())!;
    expect(overview.equityCurve).toEqual(
      backtest.equityCurve.map(({ date, equity }) => ({ date, equity }))
    );
    const finished = backtest.trades.filter(
      (t) => t.exitReason !== "end_of_window"
    );
    expect(finished.length).toBeGreaterThan(1);
    expect(overview.closed).toHaveLength(finished.length);
    expect(overview.closed.reduce((sum, t) => sum + t.pl, 0)).toBeCloseTo(
      finished.reduce((sum, t) => sum + t.pl, 0),
      6
    );
    expect(overview.benchmarkReturnPct).toBeGreaterThan(0);
  });

  it("does nothing twice for the same day", async () => {
    await startPaperTrading();
    await advanceOn(280);
    expect(await advanceOn(280)).toBe("up-to-date");
    expect(store.points).toHaveLength(1);
  });

  it("does not run twice at the same time", async () => {
    await startPaperTrading();
    const [first, second] = await Promise.all([advanceOn(280), advanceOn(280)]);
    expect([first, second]).toEqual(["advanced", "already-running"]);
  });

  it("records a trade that is bought and stopped out on the same day", async () => {
    await startPaperTrading();
    await advanceOn(280);
    bars.AAA[281] = { ...bars.AAA[281], low: 1 };
    await advanceOn(281);
    const [trade] = (await getPaperOverview())!.closed;
    expect(trade).toMatchObject({
      symbol: "AAA",
      entryDate: dayOf(281),
      exitDate: dayOf(281),
      exitReason: "stop",
    });
  });

  it("never buys a stock on a day before it joined the watchlist", async () => {
    store.watchlist[0].addedAt = new Date(`${dayOf(300)}T00:00:00Z`);
    await startPaperTrading();
    await advanceOn(280);
    await advanceOn(310); // catches up on days 281-310 in one go
    const bought = store.trades.filter((t) => t.symbol === "AAA");
    expect(bought.length).toBeGreaterThan(0);
    for (const t of bought) expect(t.entryDate! > dayOf(300)).toBe(true);
  });
});

describe("unreliable prices", () => {
  it("waits when too few stocks have prices, and changes nothing", async () => {
    await startPaperTrading();
    delete bars.AAA;
    delete bars.BBB;
    expect(await advanceOn(280)).toBe("waiting-for-prices");
    expect(store.account?.lastSession).toBeNull();
  });

  it("keeps finished days when only the newest one lacks prices", async () => {
    await startPaperTrading();
    await advanceOn(280);
    // Everything but the index stops one day early.
    for (const s of ["AAA", "BBB", "CCC"]) bars[s] = bars[s].slice(0, 282);
    expect(await advanceOn(282)).toBe("advanced");
    expect(store.account?.lastSession).toBe(dayOf(281));
    expect(await advanceOn(282)).toBe("waiting-for-prices");
  });

  it("waits for a held stock at first, then moves on without it", async () => {
    store.watchlist.push(
      ...["D1", "D2", "D3", "D4", "D5"].map((symbol) => {
        bars[symbol] = series(-0.1, 0);
        return { symbol, addedAt: new Date("2024-01-01") };
      })
    );
    await startPaperTrading();
    await advanceOn(280);
    await advanceOn(281);
    delete bars.AAA;
    expect(await advanceOn(282)).toBe("waiting-for-prices");
    expect(await advanceOn(290)).toBe("advanced");
    // Still held, valued at its last known price.
    const { open } = (await getPaperOverview())!;
    expect(open.map((t) => t.symbol)).toContain("AAA");
  });
});
