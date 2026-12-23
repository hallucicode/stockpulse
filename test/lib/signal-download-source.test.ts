import { beforeEach, describe, expect, it, vi } from "vitest";

// A small in-memory database, so the tests check what ends up stored.
type Row = Record<string, any>;
const { store, dbMock, finnhub, cron, logMock } = vi.hoisted(() => {
  const store = {
    downloads: new Map<string, Row>(),
    news: [] as Row[],
    insiders: [] as Row[],
    watchlist: [] as string[],
  };
  const dbMock = {
    watchlistStock: {
      findMany: async () => store.watchlist.map((symbol) => ({ symbol })),
    },
    signalDownload: {
      findUnique: async ({ where }: Row) => store.downloads.get(where.kind),
      findMany: async () => Array.from(store.downloads.values()),
      upsert: async ({ where, create }: Row) => {
        store.downloads.set(where.kind, { ...create });
      },
      update: async ({ where, data }: Row) => {
        Object.assign(store.downloads.get(where.kind)!, data);
      },
    },
    newsItem: {
      findMany: async ({ where }: Row) =>
        store.news.filter(
          (n) =>
            n.symbol === where.symbol &&
            where.externalId.in.includes(n.externalId)
        ),
      createMany: vi.fn(async ({ data }: Row) => {
        store.news.push(...data);
      }),
    },
    insiderTransaction: {
      findMany: async ({ where }: Row) =>
        store.insiders.filter((r) => r.symbol === where.symbol),
      createMany: async ({ data }: Row) => {
        store.insiders.push(...data);
      },
      update: async ({ where, data }: Row) => {
        Object.assign(store.insiders.find((r) => r.id === where.id)!, data);
      },
    },
  };
  return {
    store,
    dbMock,
    finnhub: { finnhubFetch: vi.fn(), getFinnhubKey: vi.fn() },
    cron: { isCronRunning: vi.fn() },
    logMock: { log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } },
  };
});
vi.mock("@/lib/db", () => ({ db: dbMock }));
vi.mock("@/lib/finnhub", () => finnhub);
vi.mock("@/lib/scheduler", () => cron);
vi.mock("@/lib/logger", () => logMock);
vi.mock("@/lib/throttle", async (original) => ({
  ...(await original<typeof import("@/lib/throttle")>()),
  sleep: async () => {},
}));

import {
  continueSignalDownloads,
  getSignalDownloads,
  startSignalDownloads,
} from "@/lib/signal-download-source";

const NOW = new Date("2026-06-30T12:00:00Z");
const seconds = (iso: string) => Date.parse(iso) / 1000;
const headline = (id: number, iso: string) => ({
  id,
  headline: `Headline ${id}`,
  summary: "long text",
  datetime: seconds(iso),
});
const trade = (over: Row = {}) => ({
  name: "Jane Doe",
  change: 100,
  transactionDate: "2026-05-01",
  filingDate: "2026-05-04",
  transactionCode: "P",
  transactionPrice: 10,
  ...over,
});
const ok = (data: unknown) => ({ status: "ok", data });

/** Answer each request from the given function; empty by default. */
function provide(answer: (path: string, params: Row) => unknown) {
  finnhub.finnhubFetch.mockImplementation(
    async (path: string, params: Row) =>
      answer(path, params) ??
      ok(path === "/company-news" ? [] : { data: [] })
  );
}
const requestsFor = (path: string) =>
  finnhub.finnhubFetch.mock.calls
    .filter(([p]) => p === path)
    .map(([, params]) => params as Row);

beforeEach(() => {
  vi.clearAllMocks();
  store.downloads.clear();
  store.news = [];
  store.insiders = [];
  store.watchlist = ["BBB", "AAA", "^VIX"];
  finnhub.getFinnhubKey.mockReturnValue("key");
  cron.isCronRunning.mockReturnValue(false);
  provide(() => undefined);
});

describe("starting", () => {
  it("needs an API key", async () => {
    finnhub.getFinnhubKey.mockReturnValue(undefined);
    await expect(startSignalDownloads()).rejects.toThrow(/FINNHUB_API_KEY/);
  });

  it("does nothing until started, and leaves a running download alone", async () => {
    await continueSignalDownloads(NOW);
    expect(finnhub.finnhubFetch).not.toHaveBeenCalled();
    await startSignalDownloads();
    store.downloads.get("news")!.processed = 1;
    await startSignalDownloads();
    expect(store.downloads.get("news")!.processed).toBe(1);
  });
});

describe("downloading", () => {
  it("covers every tradable stock, insiders first, and finishes", async () => {
    await startSignalDownloads();
    await continueSignalDownloads(NOW);
    expect(finnhub.finnhubFetch.mock.calls.map(([p, q]) => [p, q.symbol])).toEqual([
      ["/stock/insider-transactions", "AAA"],
      ["/stock/insider-transactions", "BBB"],
      ["/company-news", "AAA"],
      ["/company-news", "BBB"],
    ]);
    for (const d of await getSignalDownloads()) {
      expect(d).toMatchObject({ processed: 2, total: 2, failed: 0 });
      expect(d.finishedAt).toBeInstanceOf(Date);
    }
    expect(requestsFor("/company-news")[0].from).toBe("2025-06-30");
  });

  it("can be repeated later, without storing anything twice", async () => {
    provide((path, { symbol }) =>
      symbol !== "AAA"
        ? undefined
        : path === "/company-news"
          ? ok([headline(1, "2026-06-01"), headline(1, "2026-06-01")])
          : ok({ data: [trade(), trade()] })
    );
    for (let i = 0; i < 2; i++) {
      await startSignalDownloads();
      await continueSignalDownloads(NOW);
    }
    expect(store.news).toHaveLength(1);
    expect(store.news[0].headline).toBe("Headline 1");
    expect(store.insiders).toHaveLength(1);
    expect(store.downloads.get("news")!.rowsAdded).toBe(0);
  });

  it("follows older pages, and samples very busy stocks once a week", async () => {
    store.watchlist = ["BUSY"];
    // 250 headlines on the last day of whatever range is asked for.
    provide((path, { to }) =>
      path === "/company-news"
        ? ok(
            Array.from({ length: 250 }, (_, i) =>
              headline(seconds(to) + i, `${to}T10:00:00Z`)
            )
          )
        : undefined
    );
    await startSignalDownloads();
    await continueSignalDownloads(NOW);
    const ends = requestsFor("/company-news").map((q) => q.to);
    expect(ends.slice(0, 3)).toEqual(["2026-06-30", "2026-06-23", "2026-06-16"]);
    expect(ends).toHaveLength(53);
    // The scanner looks at 50 headlines at most.
    expect(store.news).toHaveLength(53 * 50);
  });

  it("stores when a trade became public, also on rows saved earlier", async () => {
    store.watchlist = ["AAA"];
    store.insiders = [
      {
        id: "old",
        symbol: "AAA",
        filerName: "Jane Doe",
        transactionDate: new Date("2026-05-01"),
        shareChange: 100,
        filingDate: null,
      },
    ];
    provide((path) =>
      path === "/stock/insider-transactions"
        ? ok({ data: [trade(), trade({ name: "New Person" }), trade({ change: 0 })] })
        : undefined
    );
    await startSignalDownloads();
    await continueSignalDownloads(NOW);
    expect(store.insiders.map((r) => [r.filerName, r.filingDate])).toEqual([
      ["Jane Doe", new Date("2026-05-04")],
      ["New Person", new Date("2026-05-04")],
    ]);
    expect(store.downloads.get("insiders")!.rowsAdded).toBe(1);
  });
});

describe("interruptions", () => {
  it("lets the daily updates go first", async () => {
    await startSignalDownloads();
    cron.isCronRunning.mockImplementation((n: string) => n === "news.refresh");
    await continueSignalDownloads(NOW);
    expect(finnhub.finnhubFetch).not.toHaveBeenCalled();
    expect(store.downloads.get("insiders")!.waitingFor).toBe("daily-updates");
  });

  it.each([
    ["the provider's limit", { status: "rate_limited" }],
    ["no internet", { status: "error", error: new Error("offline") }],
  ])("continues with the same stock after %s", async (_name, problem) => {
    let broken = true;
    provide((path, { symbol }) =>
      broken && path !== "/company-news" && symbol === "BBB"
        ? problem
        : undefined
    );
    await startSignalDownloads();
    await continueSignalDownloads(NOW);
    expect(store.downloads.get("insiders")).toMatchObject({
      cursor: "AAA",
      processed: 1,
      waitingFor: "provider",
      finishedAt: null,
    });
    broken = false;
    finnhub.finnhubFetch.mockClear();
    await continueSignalDownloads(NOW);
    expect(requestsFor("/stock/insider-transactions").map((q) => q.symbol)).toEqual(["BBB"]);
    expect(store.downloads.get("insiders")).toMatchObject({
      processed: 2,
      failed: 0,
      waitingFor: null,
    });
  });

  it("retries after a database problem, and says so in the log", async () => {
    store.watchlist = ["AAA"];
    provide((path) =>
      path === "/company-news" ? ok([headline(1, "2026-06-01")]) : undefined
    );
    dbMock.newsItem.createMany.mockRejectedValueOnce(new Error("busy"));
    await startSignalDownloads();
    await continueSignalDownloads(NOW);
    expect(store.downloads.get("news")!.finishedAt).toBeNull();
    expect(logMock.log.warn).toHaveBeenCalledWith(
      "signal-download",
      "paused",
      expect.objectContaining({ symbol: "AAA" })
    );
    await continueSignalDownloads(NOW);
    expect(store.news).toHaveLength(1);
  });

  it("skips a stock the provider refuses and counts it", async () => {
    provide((_path, { symbol }) =>
      symbol === "AAA" ? { status: "error", error: "HTTP 403" } : undefined
    );
    await startSignalDownloads();
    await continueSignalDownloads(NOW);
    expect(store.downloads.get("news")).toMatchObject({
      processed: 2,
      failed: 1,
    });
  });
});
