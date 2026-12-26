import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  db: { alert: { findFirst: vi.fn(), create: vi.fn() } },
}));
vi.mock("@/lib/market-data", () => ({ getQuote: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ notifyPositionNotice: vi.fn() }));

import { db } from "@/lib/db";
import { getQuote } from "@/lib/market-data";
import { notifyPositionNotice } from "@/lib/notifications";
import { alertOnPosition } from "@/lib/position-alerts";

const position = { id: "p1", symbol: "AAA", buyPrice: 100 };

/** Remembers created alerts, so repeated runs behave as with a real table. */
let stored: Record<string, unknown>[];

beforeEach(() => {
  vi.clearAllMocks();
  stored = [];
  vi.mocked(db.alert.findFirst).mockImplementation((({ where }: any) =>
    Promise.resolve(
      stored.find((row) =>
        Object.entries(where).every(([key, value]) => row[key] === value)
      ) ?? null
    )) as any);
  vi.mocked(db.alert.create).mockImplementation((({ data }: any) => {
    stored.push(data);
    return Promise.resolve(data);
  }) as any);
  vi.mocked(notifyPositionNotice).mockResolvedValue(true);
});

const quote = (price: number) =>
  vi.mocked(getQuote).mockResolvedValue({ price } as any);

describe("alertOnPosition", () => {
  it("does nothing for a normal move", async () => {
    quote(98);
    expect(await alertOnPosition(position)).toBe("nothing-to-report");
    expect(notifyPositionNotice).not.toHaveBeenCalled();
  });

  it("sends a notice once, however often the check runs", async () => {
    quote(80);
    expect(await alertOnPosition(position)).toBe("sent");
    quote(78);
    expect(await alertOnPosition(position)).toBe("already-sent");
    expect(notifyPositionNotice).toHaveBeenCalledTimes(1);
  });

  it("treats another purchase of the same stock separately", async () => {
    quote(80);
    await alertOnPosition(position);
    expect(await alertOnPosition({ ...position, id: "p2" })).toBe("sent");
  });

  it("still sends a gain notice after an earlier loss notice", async () => {
    quote(80);
    await alertOnPosition(position);
    quote(130);
    expect(await alertOnPosition(position)).toBe("sent");
  });

  it("tries again next time when sending failed", async () => {
    quote(80);
    vi.mocked(notifyPositionNotice).mockResolvedValueOnce(false);
    expect(await alertOnPosition(position)).toBe("not-sent");
    expect(await alertOnPosition(position)).toBe("sent");
  });

  it("reports an unusable price as an error, not as a loss", async () => {
    quote(0);
    await expect(alertOnPosition(position)).rejects.toThrow(/positive prices/);
    expect(notifyPositionNotice).not.toHaveBeenCalled();
  });
});
