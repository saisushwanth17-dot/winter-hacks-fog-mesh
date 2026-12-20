import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";

// Minimal canvas context stub for jsdom
HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
  scale: vi.fn(),
  save: vi.fn(),
  restore: vi.fn(),
  clearRect: vi.fn(),
  fillRect: vi.fn(),
  strokeRect: vi.fn(),
  rect: vi.fn(),
  clip: vi.fn(),
  translate: vi.fn(),
  rotate: vi.fn(),
  beginPath: vi.fn(),
  moveTo: vi.fn(),
  lineTo: vi.fn(),
  quadraticCurveTo: vi.fn(),
  arc: vi.fn(),
  roundRect: vi.fn(),
  fill: vi.fn(),
  stroke: vi.fn(),
  fillText: vi.fn(),
  strokeText: vi.fn(),
  measureText: vi.fn(() => ({ width: 40 })),
  createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  setLineDash: vi.fn(),
  closePath: vi.fn(),
}));

afterEach(() => {
  cleanup();
});

describe("ZeroVis Driver Co-Pilot Onboarding & 3-Tab Navigation", () => {
  it("starts with destination onboarding and transitions into Driver Co-Pilot", async () => {
    render(<App />);
    expect(screen.getByText("Where are you heading?")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /USE MY LIVE GPS ORIGIN/i })
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByText("Agra Freight Terminal (Yamuna Expy)")
    );

    await waitFor(() => {
      expect(screen.getByText("ROUTE SAFE SPEED")).toBeInTheDocument();
    });
    expect(screen.getByText("TRIP SUMMARY")).toBeInTheDocument();

    const startBtn = screen.getByRole("button", {
      name: /Simulate Drive/i,
    });
    fireEvent.click(startBtn);

    expect(screen.getByText("HMV SAFE SPEED LIMIT")).toBeInTheDocument();
    expect(screen.getByText("SIM TRUCK SPEED")).toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(nav).getByRole("button", { name: /Co-Pilot/i })).toBeInTheDocument();
    expect(within(nav).getByRole("button", { name: /Route/i })).toBeInTheDocument();
    expect(within(nav).getByRole("button", { name: /Demo & AWS/i })).toBeInTheDocument();
  });

  it("switches to Route tab and changes active expressway corridor", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /Route/i }));

    expect(screen.getByText("Select Fog Corridor")).toBeInTheDocument();
    expect(
      screen.getByText("Safe Truck Lay-bys & Toll Plazas")
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByText("Lucknow Transport Nagar (Agra-Lucknow Expy)")
    );
    // Switches back to Co-Pilot with the selected route
    await waitFor(() => {
      expect(screen.getByText("ROUTE SAFE SPEED")).toBeInTheDocument();
    });
  });

  it("switches to Demo & AWS tab, removes notification panels, and navigates to Settings tab", () => {
    render(<App />);
    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(nav).getByRole("button", { name: /Settings/i })).toBeInTheDocument();

    fireEvent.click(within(nav).getByRole("button", { name: /Demo & AWS/i }));

    expect(
      screen.getByRole("button", { name: /\[01\] SINGLE PARKED CAR/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /\[02\] BLACK-FOG CONVOY/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /\[03\] RESET CORRIDOR/i })
    ).toBeInTheDocument();

    // Notification management & history removed from Demo & AWS
    expect(screen.queryByText("Stay informed on the road")).not.toBeInTheDocument();
    expect(screen.queryByText("Notification History")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Install ZeroVis" })).not.toBeInTheDocument();

    // All notification controls & history live inside Settings
    fireEvent.click(within(nav).getByRole("button", { name: /Settings/i }));
    expect(screen.getByRole("heading", { name: "Notifications & Alerts" })).toBeInTheDocument();
    expect(screen.getByText("6. Notification History")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Test Local Notification" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Install ZeroVis" })).toBeInTheDocument();
  });
});
