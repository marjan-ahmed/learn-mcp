import { describe, expect, it } from "vitest";
import { lastFullMonth, previousOfPreset, previousPeriod, resolvePreset } from "../../src/sales/dashboard";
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

  it("takes only the six named periods", () => {
    expect(dashboardInputSchema.safeParse({ panels: ["kpis"], period: "last_quarter" }).success).toBe(true);
    for (const period of ["next_month", "Q3", "2026-Q3", ""]) expect(dashboardInputSchema.safeParse({ panels: ["kpis"], period }).success, period).toBe(false);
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

  it("compares this month so far with the same days of last month (the ChatGPT eval compared Dec 1-17 with Nov 14-30)", () => {
    expect(previousPeriod("2026-12-01", "2026-12-17")).toEqual({ from: "2026-11-01", to: "2026-11-17" });
    expect(previousPeriod("2026-03-01", "2026-03-30")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
  });

  it("compares any other range with the same number of days just before", () => {
    expect(previousPeriod("2026-12-05", "2026-12-17")).toEqual({ from: "2026-11-22", to: "2026-12-04" });
    expect(previousPeriod("2026-12-10", "2026-12-10")).toEqual({ from: "2026-12-09", to: "2026-12-09" });
  });

  it("works out named periods in the company's fiscal year, so the model never does date arithmetic", () => {
    const today = new Date("2026-12-17T03:00:00Z");
    // Fiscal year from January.
    expect(resolvePreset("this_month", 1, today)).toEqual({ from: "2026-12-01", to: "2026-12-17" });
    expect(resolvePreset("last_month", 1, today)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(resolvePreset("this_quarter", 1, today)).toEqual({ from: "2026-10-01", to: "2026-12-17" });
    expect(resolvePreset("last_quarter", 1, today)).toEqual({ from: "2026-07-01", to: "2026-09-30" });
    expect(resolvePreset("this_year", 1, today)).toEqual({ from: "2026-01-01", to: "2026-12-17" });
    expect(resolvePreset("last_year", 1, today)).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    // Fiscal year from July: December is in the second quarter of FY 2026-27.
    expect(resolvePreset("last_quarter", 7, today)).toEqual({ from: "2026-07-01", to: "2026-09-30" });
    expect(resolvePreset("this_year", 7, today)).toEqual({ from: "2026-07-01", to: "2026-12-17" });
    expect(resolvePreset("last_year", 7, today)).toEqual({ from: "2025-07-01", to: "2026-06-30" });
    // Fiscal year from April, in February: Q4 runs January to March.
    const feb = new Date("2027-02-10T00:00:00Z");
    expect(resolvePreset("this_quarter", 4, feb)).toEqual({ from: "2027-01-01", to: "2027-02-10" });
    expect(resolvePreset("last_quarter", 4, feb)).toEqual({ from: "2026-10-01", to: "2026-12-31" });
    expect(resolvePreset("this_year", 4, feb)).toEqual({ from: "2026-04-01", to: "2027-02-10" });
  });

  it("compares a named period with the one before: whole with whole, so far with the same stretch", () => {
    expect(previousOfPreset("last_quarter", { from: "2026-07-01", to: "2026-09-30" })).toEqual({ from: "2026-04-01", to: "2026-06-30" });
    expect(previousOfPreset("this_month", { from: "2026-12-01", to: "2026-12-17" })).toEqual({ from: "2026-11-01", to: "2026-11-17" });
    expect(previousOfPreset("this_month", { from: "2026-03-01", to: "2026-03-31" })).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(previousOfPreset("this_year", { from: "2026-01-01", to: "2026-12-17" })).toEqual({ from: "2025-01-01", to: "2025-12-17" });
    expect(previousOfPreset("last_year", { from: "2025-01-01", to: "2025-12-31" })).toEqual({ from: "2024-01-01", to: "2024-12-31" });
  });

  it("defaults to the last full calendar month", () => {
    expect(lastFullMonth(new Date("2026-12-17T03:00:00Z"))).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(lastFullMonth(new Date("2026-01-05T00:00:00Z"))).toEqual({ from: "2025-12-01", to: "2025-12-31" });
  });
});
