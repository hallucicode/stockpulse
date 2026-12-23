import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import AdminPage from "@/app/admin/page";

// next/link renders as an anchor in tests, but we mock it explicitly so the
// test doesn't depend on Next's client-only shims. This mirrors the pattern
// used elsewhere for module-level dependencies.
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

describe("AdminPage", () => {
  it("renders the page title and back-to-app link", () => {
    render(<AdminPage />);
    expect(screen.getByRole("heading", { level: 1, name: /admin/i })).toBeDefined();
    const back = screen.getByRole("link", { name: /back to app/i });
    expect(back.getAttribute("href")).toBe("/");
  });

  it("lists Backtest, Historical bars, and Logs as links to their routes", () => {
    const { container } = render(<AdminPage />);

    // Every internal tool is reachable as a real anchor with the correct
    // href — this is the whole point of the admin index. We assert on href
    // directly (rather than by role+name) because the tool descriptions
    // cross-reference each other in prose, which makes name-based lookups
    // ambiguous.
    expect(container.querySelector('a[href="/backtest"]')).not.toBeNull();
    expect(container.querySelector('a[href="/paper"]')).not.toBeNull();
    expect(container.querySelector('a[href="/historical"]')).not.toBeNull();
    expect(container.querySelector('a[href="/logs"]')).not.toBeNull();

    // And the heading text for each tool is present, so the index is
    // scannable at a glance.
    expect(
      screen.getByRole("heading", { level: 2, name: /^backtest$/i })
    ).toBeDefined();
    expect(
      screen.getByRole("heading", { level: 2, name: /^historical data$/i })
    ).toBeDefined();
    expect(
      screen.getByRole("heading", { level: 2, name: /^logs & health$/i })
    ).toBeDefined();
  });

  it("shows a one-line description for each tool", () => {
    render(<AdminPage />);
    // Descriptions are what make the index navigable at a glance. We assert
    // a distinctive phrase from each so future edits don't accidentally
    // reduce them to bare links.
    expect(screen.getByText(/walk-forward simulator/i)).toBeDefined();
    expect(screen.getByText(/start downloads/i)).toBeDefined();
    expect(screen.getByText(/structured log stream/i)).toBeDefined();
  });
});
