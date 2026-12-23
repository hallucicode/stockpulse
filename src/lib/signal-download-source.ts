// One-off download of past insider trades and news, edge part.
//
// `startSignalDownloads` records that there is work to do. The scheduler
// calls `continueSignalDownloads` every minute; it works through the
// watchlist and saves its place after every stock. Anything temporary
// (provider limit, no internet, closing the app) simply ends the current
// round, and the next round continues with the same stock.

import type { SignalDownload } from "@prisma/client";
import { NEWS_CONFIG, SIGNAL_DOWNLOAD_CONFIG as CFG } from "./config";
import { db } from "./db";
import { finnhubFetch, getFinnhubKey } from "./finnhub";
import {
  toInsiderRecord,
  type FinnhubInsiderResponse,
} from "./insiders-source";
import { log } from "./logger";
import type { FinnhubNewsRow } from "./news-source";
import { isCronRunning } from "./scheduler";
import {
  daysBefore,
  isDensePage,
  isoDay,
  nextPageEnd,
  type PageResult,
} from "./signal-download";
import { sleep } from "./throttle";
import { isTradableSymbol } from "./trading-simulator";

/** In the order they are downloaded: the quick one first. */
export const DOWNLOAD_KINDS = ["insiders", "news"] as const;
export type DownloadKind = (typeof DOWNLOAD_KINDS)[number];

/** Daily jobs that share the provider's limit of 60 requests a minute. */
const DAILY_JOBS = [
  "news.refresh",
  "insiders.refresh",
  "fundamentals.refresh",
  "earnings.refresh",
];

/** Something that should pass by itself: stop now, retry next round. */
class TemporaryProblem extends Error {}
/** The provider will not serve this stock: skip it. */
class StockUnavailable extends Error {}

async function downloadableSymbols(): Promise<string[]> {
  const watchlist = await db.watchlistStock.findMany({
    select: { symbol: true },
  });
  // Plain code-unit order, so that `symbol > cursor` agrees with it.
  return watchlist
    .map((w) => w.symbol)
    .filter(isTradableSymbol)
    .sort();
}

/** Begin (or repeat) both downloads. One already in progress is left alone. */
export async function startSignalDownloads(): Promise<void> {
  if (!getFinnhubKey()) {
    throw new Error("FINNHUB_API_KEY is not set in .env");
  }
  const total = (await downloadableSymbols()).length;
  for (const kind of DOWNLOAD_KINDS) {
    const existing = await db.signalDownload.findUnique({ where: { kind } });
    if (existing && existing.finishedAt === null) continue;
    const fresh = {
      total,
      processed: 0,
      failed: 0,
      rowsAdded: 0,
      cursor: "",
      waitingFor: null,
      startedAt: new Date(),
      finishedAt: null,
    };
    await db.signalDownload.upsert({
      where: { kind },
      create: { kind, ...fresh },
      update: fresh,
    });
    log.info("signal-download", "started", { kind, total });
  }
}

/** Progress of both downloads, in download order. Empty before the start. */
export async function getSignalDownloads(): Promise<SignalDownload[]> {
  const rows = await db.signalDownload.findMany();
  return DOWNLOAD_KINDS.flatMap((kind) => rows.filter((r) => r.kind === kind));
}

/** One round: work until done, or until something temporary gets in the way. */
export async function continueSignalDownloads(
  now: Date = new Date()
): Promise<void> {
  const unfinished = (await getSignalDownloads()).filter(
    (d) => d.finishedAt === null
  );
  for (const download of unfinished) {
    if (!(await continueDownload(download, now))) return;
  }
}

/** Returns true when this download is complete. */
async function continueDownload(
  download: SignalDownload,
  now: Date
): Promise<boolean> {
  const kind = download.kind as DownloadKind;
  const save = (data: Partial<SignalDownload>) =>
    db.signalDownload.update({ where: { kind }, data });

  let { processed, failed, rowsAdded } = download;
  const symbols = await downloadableSymbols();
  const remaining = symbols.filter((s) => s > download.cursor);
  for (const symbol of remaining) {
    if (DAILY_JOBS.some(isCronRunning)) {
      await save({ waitingFor: "daily-updates" });
      return false;
    }
    try {
      rowsAdded += await downloadStock(kind, symbol, now);
    } catch (err) {
      if (!(err instanceof StockUnavailable)) {
        const level = err instanceof TemporaryProblem ? "info" : "warn";
        log[level]("signal-download", "paused", { kind, symbol, error: err });
        await save({ waitingFor: "provider" });
        return false;
      }
      log.warn("signal-download", "stock.unavailable", {
        kind,
        symbol,
        reason: err.message,
      });
      failed += 1;
    }
    processed += 1;
    await save({
      processed,
      failed,
      rowsAdded,
      cursor: symbol,
      waitingFor: null,
    });
  }
  // The watchlist can change along the way, so the total may not add up.
  await save({ total: processed, waitingFor: null, finishedAt: new Date() });
  log.info("signal-download", "done", { kind, processed, failed, rowsAdded });
  return true;
}

/** Fetch every page for one stock; returns how many new rows were stored. */
async function downloadStock(
  kind: DownloadKind,
  symbol: string,
  now: Date
): Promise<number> {
  const rules = CFG[kind];
  const today = isoDay(now);
  const from = daysBefore(today, rules.historyDays);
  const download = kind === "news" ? downloadNewsPage : downloadInsiderPage;

  let added = 0;
  let end: string | null = today;
  while (end !== null) {
    const { page, stored } = await download(symbol, from, end);
    added += stored;
    end = page && nextPageEnd(page, rules);
    await sleep(CFG.requestSpacingMs);
  }
  return added;
}

interface PageOutcome {
  /** null when the provider had nothing in this range. */
  page: PageResult | null;
  stored: number;
}

async function request<T>(
  path: string,
  params: Record<string, string>
): Promise<T> {
  const result = await finnhubFetch<T>(path, params);
  if (result.status === "ok") return result.data;
  if (result.status === "error" && typeof result.error === "string") {
    // The provider answered, and said no ("HTTP 403").
    throw new StockUnavailable(result.error);
  }
  throw new TemporaryProblem(result.status);
}

function describePage(from: string, end: string, days: string[]): PageResult {
  const oldestDay = days.reduce((a, b) => (a < b ? a : b));
  return { from, end, rowCount: days.length, oldestDay };
}

async function downloadNewsPage(
  symbol: string,
  from: string,
  end: string
): Promise<PageOutcome> {
  const params = { symbol, from, to: end };
  const rows = (await request<FinnhubNewsRow[]>("/company-news", params))
    .filter((r) => r.id && r.headline && r.datetime)
    .sort((a, b) => b.datetime - a.datetime);
  if (rows.length === 0) return { page: null, stored: 0 };
  const dayOf = (r: FinnhubNewsRow) => isoDay(new Date(r.datetime * 1000));
  const page = describePage(from, end, rows.map(dayOf));

  // The scanner never looks at more than this many headlines, so for a
  // stock sampled once a week the rest of the page has no use.
  const wanted = isDensePage(page, CFG.news)
    ? rows.slice(0, NEWS_CONFIG.maxItemsPerSymbol)
    : rows;
  const byId = new Map(wanted.map((r) => [String(r.id), r]));
  const known = await db.newsItem.findMany({
    where: { symbol, externalId: { in: Array.from(byId.keys()) } },
    select: { externalId: true },
  });
  known.forEach((k) => byId.delete(k.externalId));

  const records = Array.from(byId, ([externalId, r]) => ({
    symbol,
    externalId,
    headline: r.headline,
    // The summary is left out: it is only shown for current news, and
    // would double the disk space.
    source: r.source ?? "",
    url: r.url ?? "",
    category: r.category ?? "",
    publishedAt: new Date(r.datetime * 1000),
  }));
  await insertInChunks(records, (data) => db.newsItem.createMany({ data }));
  return { page, stored: records.length };
}

type InsiderRecord = NonNullable<ReturnType<typeof toInsiderRecord>>;

const insiderKey = (
  r: Pick<InsiderRecord, "filerName" | "transactionDate" | "shareChange">
) => `${r.filerName}|${r.transactionDate.toISOString()}|${r.shareChange}`;

async function downloadInsiderPage(
  symbol: string,
  from: string,
  end: string
): Promise<PageOutcome> {
  const response = await request<FinnhubInsiderResponse>(
    "/stock/insider-transactions",
    { symbol, from, to: end }
  );
  const rows = response.data ?? [];
  const days = rows.flatMap((r) => r.transactionDate?.slice(0, 10) ?? []);
  if (days.length === 0) return { page: null, stored: 0 };
  const page = describePage(from, end, days);

  const byKey = new Map<string, InsiderRecord>();
  for (const row of rows) {
    const record = toInsiderRecord(symbol, row);
    if (record) byKey.set(insiderKey(record), record);
  }
  const known = await db.insiderTransaction.findMany({
    where: { symbol, transactionDate: { gte: new Date(page.oldestDay) } },
  });
  for (const row of known) {
    const downloaded = byKey.get(insiderKey(row));
    byKey.delete(insiderKey(row));
    // Rows stored before the filing date was kept: fill it in.
    if (row.filingDate === null && downloaded?.filingDate) {
      await db.insiderTransaction.update({
        where: { id: row.id },
        data: { filingDate: downloaded.filingDate },
      });
    }
  }
  const records = Array.from(byKey.values());
  await insertInChunks(records, (data) =>
    db.insiderTransaction.createMany({ data })
  );
  return { page, stored: records.length };
}

async function insertInChunks<T>(
  records: T[],
  insert: (chunk: T[]) => Promise<unknown>
): Promise<void> {
  for (let i = 0; i < records.length; i += CFG.insertChunkSize) {
    await insert(records.slice(i, i + CFG.insertChunkSize));
  }
}
