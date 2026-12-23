import { describe, expect, it } from "vitest";
import { daysBefore, isDensePage, nextPageEnd } from "@/lib/signal-download";

const RULES = { fullPageRows: 240, minStepDays: 7 };
const page = (oldestDay: string, rowCount: number) => ({
  from: "2026-01-01",
  end: "2026-06-30",
  oldestDay,
  rowCount,
});

describe("daysBefore", () => {
  it("counts back across months", () => {
    expect(daysBefore("2026-03-02", 3)).toBe("2026-02-27");
  });
});

describe("nextPageEnd", () => {
  it("stops when the page was not full: there is nothing older", () => {
    expect(nextPageEnd(page("2026-04-01", 100), RULES)).toBeNull();
  });

  it("continues from the oldest day, which may have been cut short", () => {
    expect(nextPageEnd(page("2026-04-01", 247), RULES)).toBe("2026-04-01");
  });

  it("jumps a week back when a page covers less than a week", () => {
    const busy = page("2026-06-29", 247);
    expect(isDensePage(busy, RULES)).toBe(true);
    expect(nextPageEnd(busy, RULES)).toBe("2026-06-23");
  });

  it("stops at the first day we want", () => {
    const last = { ...page("2026-01-01", 247), end: "2026-01-05" };
    expect(nextPageEnd(last, RULES)).toBeNull();
  });
});
