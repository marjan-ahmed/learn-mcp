import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dashboardOutputSchema, PANEL_NAMES, PANELS, type DashboardOutput } from "../src/sales/dashboard-schema";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteCompanies, PROBE, requireDatabase, seedFromDemo, seedProbe } from "./neon";

// show_sales_dashboard (step 19) against the Neon dev branch, with two
// throwaway companies, as in sales.test.ts:
//   seeded = a copy of the demo data
//   probe  = one unmistakable sale (Probe Imports Ltd, Probe Widget)
// Every panel must come back in its own shape, and neither company may ever
// see the other's rows in any panel.

let seeded: TestUser;
let probe: TestUser;

// The demo data's first quarter, and the quarter before it for comparison.
const Q1 = { from: "2026-01-01", to: "2026-03-31" };
// All twelve panels, in two calls of six.
const FIRST = PANEL_NAMES.slice(0, 6);
const SECOND = PANEL_NAMES.slice(6, 12);
// Wide enough to hold every order either company has.
const EVERYTHING = { from: "2000-01-01", to: "2099-12-31", compare_to_previous: false };

beforeAll(async () => {
  requireDatabase();
  seeded = await createTestUser("member");
  probe = await createTestUser("member");
  await deleteCompanies([seeded.orgId, probe.orgId]); // in case a past run stopped early
  await seedFromDemo(seeded.orgId);
  await seedProbe(probe.orgId);
}, 60_000);

afterAll(async () => {
  await deleteCompanies([seeded.orgId, probe.orgId]);
}, 60_000);

async function dashboard(args: Record<string, unknown>): Promise<{ text: string; out: DashboardOutput }> {
  const r = await callTool("show_sales_dashboard", args);
  expect(r.isError, r.content?.[0]?.text).toBeFalsy();
  const parsed = dashboardOutputSchema.safeParse(r.structuredContent);
  expect(parsed.success, parsed.success ? "" : parsed.error.message).toBe(true);
  return { text: r.content[0]!.text, out: parsed.data! };
}

describe("show_sales_dashboard", { timeout: 120_000 }, () => {
  it("returns every panel, in the order asked, each drawn by its own kind of component", async () => {
    useToken(seeded.token);
    for (const panels of [FIRST, SECOND]) {
      const { out } = await dashboard({ ...Q1, panels });
      expect(out.panels.map((p) => p.panel)).toEqual(panels);
      for (const p of out.panels) expect(p.data.kind, p.panel).toBe(PANELS[p.panel].kind);
    }
  });

  it("works out a named period itself, and tells the model not to redraw the figures", async () => {
    useToken(seeded.token);
    const { out, text } = await dashboard({ period: "last_month", panels: ["kpis"] });
    const now = new Date();
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
    expect(out.period.from).toBe(first);
    expect(out.previous_period).not.toBeNull();
    expect(text).toContain("don't redraw them");
    const both = await callTool("show_sales_dashboard", { period: "this_month", from: "2026-01-01", to: "2026-01-31", panels: ["kpis"] });
    expect(both.isError).toBe(true);
    expect(both.content[0]!.text).toContain("not both");
  });

  it("compares a quarter with the quarter before, and fills the figures", async () => {
    useToken(seeded.token);
    const { out, text } = await dashboard({ ...Q1, panels: ["kpis", "revenue_trend", "top_products", "top_customers"] });
    expect(out.period).toEqual(Q1);
    expect(out.previous_period).toEqual({ from: "2025-10-01", to: "2025-12-31" });

    const kpis = out.panels[0]!.data;
    if (kpis.kind !== "kpis") throw new Error("kpis is not a kpis panel");
    expect(kpis.items.map((k) => k.label)).toEqual(["Revenue", "Orders", "Average order"]);
    expect(kpis.items[0]!.value).toBeGreaterThan(0);
    // Compared: a number for the quarter before (0 if it had no sales).
    for (const k of kpis.items.slice(0, 2)) expect(k.previous, k.label).not.toBeNull();

    const trend = out.panels[1]!.data;
    if (trend.kind !== "chart") throw new Error("revenue_trend is not a chart");
    expect(trend.variant).toBe("columns");
    expect(trend.rows.map((r) => r.label)).toEqual(["2026-01", "2026-02", "2026-03"]);

    for (const ranked of out.panels.slice(2)) {
      if (ranked.data.kind !== "chart") throw new Error(`${ranked.panel} is not a chart`);
      expect(ranked.data.variant).toBe("ranked");
      const values = ranked.data.rows.map((r) => r.value);
      expect(values).toEqual([...values].sort((a, b) => b - a));
      for (const r of ranked.data.rows) expect(r.previous, r.label).not.toBeNull();
    }
    // The text path: a client with no screen still gets the numbers.
    expect(text).toContain("Key figures:");
    expect(text).toContain("Top products:");
  });

  it("refuses a backwards range and a one-sided comparison with a fix the model can follow", async () => {
    useToken(seeded.token);
    const backwards = await callTool("show_sales_dashboard", { from: "2026-03-31", to: "2026-01-01", panels: ["kpis"] });
    expect(backwards.isError).toBe(true);
    expect(backwards.content[0]!.text).toMatch(/backwards/);
    const oneSided = await callTool("show_sales_dashboard", { from: "2026-01-01", panels: ["kpis"] });
    expect(oneSided.isError).toBe(true);
    expect(oneSided.content[0]!.text).toMatch(/both from and to/);
    const noCompare = await callTool("show_sales_dashboard", { from: "2026-01-01", compare_to_previous: false, panels: ["kpis"] });
    expect(noCompare.isError).toBeFalsy();
    expect(noCompare.structuredContent.previous_period).toBeNull();
  });

  it("refuses a company ID in the input", async () => {
    useToken(seeded.token);
    const r = await callTool("show_sales_dashboard", { panels: ["kpis"], org_id: probe.orgId });
    expect(r.isError).toBe(true);
  });
});

describe("show_sales_dashboard across companies", { timeout: 180_000 }, () => {
  it("the seeded company never sees the probe company's rows, in any panel", async () => {
    useToken(seeded.token);
    for (const panels of [FIRST, SECOND]) {
      for (const range of [EVERYTHING, Q1]) {
        const r = await callTool("show_sales_dashboard", { ...range, panels });
        const all = JSON.stringify(r);
        for (const marker of Object.values(PROBE)) expect(all, `${panels.join(",")}: ${marker}`).not.toContain(marker);
      }
    }
  });

  it("the probe company sees only its own one sale, never the demo company's", async () => {
    useToken(probe.token);
    const { out } = await dashboard({ ...EVERYTHING, panels: ["top_products", "top_customers", "recent_orders", "largest_orders", "slow_movers", "revenue_by_city"] });
    const names = new Set<string>();
    for (const p of out.panels) {
      if (p.data.kind === "chart") p.data.rows.forEach((r) => names.add(r.label));
      if (p.data.kind === "table") p.data.rows.forEach((r) => ["product", "customer", "city"].forEach((k) => typeof r[k] === "string" && names.add(r[k] as string)));
    }
    expect([...names].sort()).toEqual([PROBE.city, PROBE.customer, PROBE.product].sort());
  });
});
