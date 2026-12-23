import { beforeEach, describe, expect, it, vi } from "vitest";

const { sourceMock } = vi.hoisted(() => ({
  sourceMock: { getSignalDownloads: vi.fn(), startSignalDownloads: vi.fn() },
}));
vi.mock("@/lib/signal-download-source", () => sourceMock);
vi.mock("@/lib/logger", () => ({ log: { error: vi.fn() } }));

import { GET, POST } from "@/app/api/historical/signals/route";

beforeEach(() => {
  vi.resetAllMocks();
  sourceMock.getSignalDownloads.mockResolvedValue([{ kind: "news" }]);
});

describe("/api/historical/signals", () => {
  it("GET reports progress without starting anything", async () => {
    const res = await GET();
    expect(await res.json()).toEqual({ downloads: [{ kind: "news" }] });
    expect(sourceMock.startSignalDownloads).not.toHaveBeenCalled();
  });

  it("POST starts and reports", async () => {
    const res = await POST();
    expect(sourceMock.startSignalDownloads).toHaveBeenCalledOnce();
    expect(await res.json()).toEqual({ downloads: [{ kind: "news" }] });
  });

  it("explains a missing key and a missing table differently", async () => {
    sourceMock.startSignalDownloads.mockRejectedValue(
      new Error("FINNHUB_API_KEY is not set in .env")
    );
    const noKey = await POST();
    expect(noKey.status).toBe(500);
    expect((await noKey.json()).error).toMatch(/not set in \.env/);
    sourceMock.getSignalDownloads.mockRejectedValue(new Error("no table"));
    expect((await (await GET()).json()).error).toMatch(/npm run db:push/);
  });
});
