import { describe, it, expect } from "vitest";
import { getPositionNotice } from "@/lib/position-notice";

describe("getPositionNotice", () => {
  it.each([
    [85, { kind: "loss", text: "Down 15.0% since you bought" }],
    [60, { kind: "loss", text: "Down 40.0% since you bought" }],
    [125, { kind: "gain", text: "Up 25.0% since you bought" }],
    [85.1, null],
    [100, null],
    [124.9, null],
  ])("bought at 100, now %s", (price, expected) => {
    expect(getPositionNotice(price, 100)).toEqual(expected);
  });

  it.each([
    [0, 100],
    [NaN, 100],
    [100, 0],
    [-5, 100],
  ])("refuses unusable prices (%s, %s)", (price, buyPrice) => {
    expect(() => getPositionNotice(price, buyPrice)).toThrow(/positive prices/);
  });
});
