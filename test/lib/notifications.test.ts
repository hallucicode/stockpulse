import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

describe("notifications", () => {
  const ORIGINAL_ENV = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...ORIGINAL_ENV };
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    vi.restoreAllMocks();
  });

  it("logs via logger when NTFY_TOPIC is unset", async () => {
    delete process.env.NTFY_TOPIC;
    const fetchMock = vi.fn();
    global.fetch = fetchMock as any;

    const logger = await import("@/lib/logger");
    const sink = vi.fn();
    logger.setLoggerSink(sink);

    const mod = await import("@/lib/notifications");
    await mod.sendPushNotification({ title: "T", message: "M" });

    expect(sink).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "info",
        component: "notifications",
        event: "skip.no-topic",
        meta: expect.objectContaining({ title: "T", message: "M" }),
      })
    );
    expect(fetchMock).not.toHaveBeenCalled();
    logger.resetLoggerSink();
  });

  it("posts to ntfy when topic is set", async () => {
    process.env.NTFY_TOPIC = "my-topic";
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    global.fetch = fetchMock as any;

    const mod = await import("@/lib/notifications");
    await mod.sendPushNotification({
      title: "Hello",
      message: "World",
      priority: 5,
      tags: ["a", "b"],
      url: "https://example.com",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://ntfy.sh/my-topic");
    expect(init.method).toBe("POST");
    expect(init.headers.Title).toBe("Hello");
    expect(init.headers.Priority).toBe("5");
    expect(init.headers.Tags).toBe("a,b");
    expect(init.headers.Click).toBe("https://example.com");
    expect(init.body).toBe("World");
  });

  it("uses default priority 3 and empty tags when omitted", async () => {
    process.env.NTFY_TOPIC = "t2";
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    global.fetch = fetchMock as any;

    const mod = await import("@/lib/notifications");
    await mod.sendPushNotification({ title: "X", message: "Y" });
    const init = fetchMock.mock.calls[0][1];
    expect(init.headers.Priority).toBe("3");
    expect(init.headers.Tags).toBe("");
    expect(init.headers.Click).toBeUndefined();
  });

  it("catches fetch errors and logs them", async () => {
    process.env.NTFY_TOPIC = "boom";
    global.fetch = vi.fn().mockRejectedValue(new Error("network down")) as any;

    const logger = await import("@/lib/logger");
    const sink = vi.fn();
    logger.setLoggerSink(sink);

    const mod = await import("@/lib/notifications");
    await expect(
      mod.sendPushNotification({ title: "A", message: "B" })
    ).resolves.toBe(false);
    expect(sink).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "warn",
        component: "notifications",
        event: "send.failure",
      })
    );
    logger.resetLoggerSink();
  });

  it("reports success only when ntfy accepted the message", async () => {
    process.env.NTFY_TOPIC = "x";
    global.fetch = vi.fn().mockResolvedValue({ ok: true }) as any;
    const mod = await import("@/lib/notifications");
    expect(await mod.sendPushNotification({ title: "T", message: "M" })).toBe(true);

    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 429 }) as any;
    expect(await mod.sendPushNotification({ title: "T", message: "M" })).toBe(false);
  });

  it.each([
    ["loss" as const, "Down 16.0% since you bought", "5"],
    ["gain" as const, "Up 26.0% since you bought", "3"],
  ])("sends a %s notice that fetch accepts", async (kind, text, priority) => {
    process.env.NTFY_TOPIC = "x";
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    global.fetch = fetchMock as any;
    const mod = await import("@/lib/notifications");
    await mod.notifyPositionNotice("AAA", { kind, text });
    const [url, init] = fetchMock.mock.calls[0];
    // The old titles started with an emoji. Building a real Request throws
    // on those, which is why the old alerts never went out.
    const request = new Request(url, init);
    expect(request.headers.get("Title")).toBe(`AAA: ${text}`);
    expect(request.headers.get("Priority")).toBe(priority);
  });

  it("offers no way to send a buy or sell signal", async () => {
    const mod = await import("@/lib/notifications");
    expect(Object.keys(mod).filter((name) => /buy|sell/i.test(name))).toEqual([]);
  });
});
