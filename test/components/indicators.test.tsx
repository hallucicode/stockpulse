import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { SignalBadge } from "@/components/indicators";

describe("SignalBadge", () => {
  it("shows every reading in the same neutral colour", () => {
    render(<SignalBadge label="RSI Oversold" />);
    const badge = screen.getByText("RSI Oversold");
    expect(badge.className).toContain("slate");
    expect(badge.className).not.toMatch(/emerald|rose/);
  });
});
