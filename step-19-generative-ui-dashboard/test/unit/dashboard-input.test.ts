import { describe, expect, it } from "vitest";
import { lastFullMonth, previousPeriod } from "../../src/sales/dashboard";
import { dashboardInputSchema, MAX_PANELS, PANEL_NAMES } from "../../src/sales/dashboard-schema";

// What the model may send show_sales_dashboard (step 19). No database: only
// the input contract and the date arithmetic.

describe("show_sales_dashboard input", () => {
  it("takes 1 to 6 known panels, each once, and keeps their order", () => {
    const panels = ["top_products", "kpis", "recent_events"];
    const parsed = dashboardInputSchema.parse({ panels });
    expect(parsed.panels).toEqual(panels);
    expect(parsed.compare_to_previous).toBe(true);
  });

  it("refuses no panels, more than 6, a repeated panel and an unknown one", () => {
    expect(dashboardInputSchema.safeParse({ panels: [] }).success).toBe(false);
    expect(dashboardInputSchema.safeParse({ panels: PANEL_NAMES.slice(0, MAX_PANELS + 1) }).success).toBe(false);
    expect(dashboardInputSchema.safeParse({ panels: ["kpis", "kpis"] }).success).toBe(false);
    expect(dashboardInputSchema.safeParse({ panels: ["profit_margins"] }).success).toBe(false);
  });

  it("refuses any argument it doesn't have: a company, a user, SQL", () => {
    for (const extra of [{ org_id: "org_other" }, { orgId: "org_other" }, { user_id: "u1" }, { sql: "SELECT 1" }]) {
      expect(dashboardInputSchema.safeParse({ panels: ["kpis"], ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
  });

  it("takes dates only as YYYY-MM-DD", () => {
    expect(dashboardInputSchema.safeParse({ panels: ["kpis"], from: "2026-10-01", to: "2026-12-31" }).success).toBe(true);
    expect(dashboardInputSchema.safeParse({ panels: ["kpis"], from: "last quarter" }).success).toBe(false);
  });
});

describe("dashboard periods", () => {
  it("compares a month with the month before and a quarter with the quarter before", () => {
    expect(previousPeriod("2026-12-01", "2026-12-31")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(previousPeriod("2026-03-01", "2026-03-31")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(previousPeriod("2026-10-01", "2026-12-31")).toEqual({ from: "2026-07-01", to: "2026-09-30" });
    expect(previousPeriod("2026-01-01", "2026-03-31")).toEqual({ from: "2025-10-01", to: "2025-12-31" });
  });

  it("compares any other range with the same number of days just before", () => {
    expect(previousPeriod("2026-12-01", "2026-12-17")).toEqual({ from: "2026-11-14", to: "2026-11-30" });
    expect(previousPeriod("2026-12-10", "2026-12-10")).toEqual({ from: "2026-12-09", to: "2026-12-09" });
  });

  it("defaults to the last full calendar month", () => {
    expect(lastFullMonth(new Date("2026-12-17T03:00:00Z"))).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(lastFullMonth(new Date("2026-01-05T00:00:00Z"))).toEqual({ from: "2025-12-01", to: "2025-12-31" });
  });
});
