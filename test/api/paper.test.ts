import { beforeEach, describe, expect, it, vi } from "vitest";

const { sourceMock, loggerMock } = vi.hoisted(() => ({
  sourceMock: {
    advancePaperTrading: vi.fn(),
    getPaperOverview: vi.fn(),
    startPaperTrading: vi.fn(),
  },
  loggerMock: { log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } },
}));
vi.mock("@/lib/paper-trading-source", () => sourceMock);
vi.mock("@/lib/logger", () => loggerMock);

import { GET, POST } from "@/app/api/paper/route";

beforeEach(() => {
  vi.clearAllMocks();
  sourceMock.advancePaperTrading.mockResolvedValue("advanced");
  sourceMock.getPaperOverview.mockResolvedValue({ equity: 50_000 });
});

describe("/api/paper", () => {
  it("GET returns the overview, or null before the start", async () => {
    expect(await (await GET()).json()).toEqual({ overview: { equity: 50_000 } });
    sourceMock.getPaperOverview.mockResolvedValue(null);
    expect(await (await GET()).json()).toEqual({ overview: null });
  });

  it("POST opens the account and starts the first plan", async () => {
    sourceMock.startPaperTrading.mockResolvedValue(true);
    const res = await POST();
    expect(res.status).toBe(201);
    expect(sourceMock.advancePaperTrading).toHaveBeenCalledOnce();
  });

  it("POST on a running account returns it unchanged", async () => {
    sourceMock.startPaperTrading.mockResolvedValue(false);
    expect((await POST()).status).toBe(200);
  });

  it("POST still succeeds when the first plan fails; the hourly job retries", async () => {
    sourceMock.startPaperTrading.mockResolvedValue(true);
    sourceMock.advancePaperTrading.mockRejectedValue(new Error("offline"));
    expect((await POST()).status).toBe(201);
    await vi.waitFor(() =>
      expect(loggerMock.log.error).toHaveBeenCalledWith(
        "paper-trading",
        "first-plan.error",
        expect.anything()
      )
    );
  });

  it("explains what to do when the tables are missing", async () => {
    const missing = new Error("The table PaperAccount does not exist");
    sourceMock.getPaperOverview.mockRejectedValue(missing);
    sourceMock.startPaperTrading.mockRejectedValue(missing);
    for (const res of [await GET(), await POST()]) {
      expect(res.status).toBe(500);
      expect((await res.json()).error).toMatch(/npm run db:push/);
    }
  });
});
