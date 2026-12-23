import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { SignalDownloadCard } from "@/components/signal-download-card";

const download = (over = {}) => ({
  kind: "insiders",
  total: 1300,
  processed: 0,
  failed: 0,
  rowsAdded: 0,
  waitingFor: null,
  finishedAt: null,
  ...over,
});

function respondWith(...bodies: { ok?: boolean; body: unknown }[]) {
  const fetchMock = vi.fn();
  for (const { ok = true, body } of bodies) {
    fetchMock.mockResolvedValueOnce({ ok, json: async () => body });
  }
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

afterEach(() => vi.useRealTimers());

describe("SignalDownloadCard", () => {
  it("starts on click and then shows that it is running", async () => {
    const fetchMock = respondWith(
      { body: { downloads: [] } },
      { body: { downloads: [download()] } }
    );
    render(<SignalDownloadCard />);
    const button = await screen.findByRole("button", { name: "Start download" });
    await vi.waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByText(/5 years\): starting/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Running" })).toBeDisabled();
    expect(fetchMock.mock.calls[1][1]).toEqual({ method: "POST" });
  });

  it("explains every state", async () => {
    respondWith({
      body: {
        downloads: [
          download({ kind: "insiders", processed: 5 }),
          download({ kind: "news", waitingFor: "daily-updates" }),
          download({ kind: "x", waitingFor: "provider" }),
          download({ kind: "y", waitingFor: "other" }),
        ],
      },
    });
    render(<SignalDownloadCard />);
    expect(await screen.findByText(/downloading/)).toBeInTheDocument();
    expect(screen.getByText(/today's regular updates/)).toBeInTheDocument();
    expect(screen.getByText(/x: paused/)).toBeInTheDocument();
    expect(screen.getByText(/y: waiting/)).toBeInTheDocument();
  });

  it("shows the result and offers to repeat when done", async () => {
    const finishedAt = "2026-12-24T03:00:00Z";
    const done = { processed: 1300, rowsAdded: 90_000, failed: 4, finishedAt };
    respondWith({ body: { downloads: [download(done)] } });
    render(<SignalDownloadCard />);
    expect(await screen.findByText(/90,000 new items, 4 not available/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download again" })).toBeEnabled();
  });

  it("shows a server problem and recovers by itself", async () => {
    vi.useFakeTimers();
    respondWith(
      { ok: false, body: { error: "run 'npm run db:push'" } },
      { body: { downloads: [] } }
    );
    render(<SignalDownloadCard />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole("alert")).toHaveTextContent("db:push");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
