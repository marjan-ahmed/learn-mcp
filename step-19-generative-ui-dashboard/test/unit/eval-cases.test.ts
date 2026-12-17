import { describe, expect, it } from "vitest";
import dashboardCases from "../../evals/dashboard-cases.json";
import stepSeventeenCases from "../../evals/cases.json";
import { MAX_PANELS, PANEL_NAMES } from "../../src/sales/dashboard-schema";
import { DASHBOARD_URI, ORDER_FORM_URI, ORDERS_TABLE_URI, SALES_CHART_URI, TASK_STATUS_URI } from "../../src/ui/widgets";

// The eval case files can't name a tool, panel or page the server doesn't
// have: a typo there would fail every run for the wrong reason. Offline: the
// tool names are read from the registration calls in src/tools.

const sources = import.meta.glob("../../src/tools/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const TOOLS = new Set(
  Object.values(sources).flatMap((src) => [...src.matchAll(/register(?:App)?Tool\(\s*(?:server,\s*)?"([a-z_]+)"/g)].map((m) => m[1]!)),
);
const PAGES = new Set([DASHBOARD_URI, ORDER_FORM_URI, ORDERS_TABLE_URI, SALES_CHART_URI, TASK_STATUS_URI]);

type Case = { id: number; prompt: string; expect: { tool: string[]; then?: string[]; args: Record<string, unknown>; panels?: string[] }; widget: string | null; reason?: string };

describe.each([
  ["dashboard-cases.json", dashboardCases.cases as Case[]],
  ["cases.json", stepSeventeenCases.cases as Case[]],
])("eval cases in %s", (_file, cases) => {
  it("found the server's tools to check against", () => {
    expect(TOOLS.has("show_sales_dashboard")).toBe(true);
    expect(TOOLS.has("find_customers")).toBe(true);
    expect(TOOLS.size).toBeGreaterThanOrEqual(29);
  });

  it("numbers the cases 1, 2, 3... with a prompt each", () => {
    expect(cases.map((c) => c.id)).toEqual(cases.map((_, i) => i + 1));
    for (const c of cases) expect(c.prompt.trim().length, `case ${c.id}`).toBeGreaterThan(0);
  });

  it("expects exactly one tool per case: a case that can't say which tool is right can't be graded", () => {
    for (const c of cases) expect(c.expect.tool, `case ${c.id}`).toHaveLength(1);
  });

  it("names only tools, panels and pages the server has", () => {
    for (const c of cases) {
      for (const tool of [...c.expect.tool, ...(c.expect.then ?? [])]) expect(tool === "(none)" || TOOLS.has(tool), `case ${c.id}: ${tool}`).toBe(true);
      if (c.widget !== null) expect(PAGES.has(c.widget), `case ${c.id}: ${c.widget}`).toBe(true);
      for (const panel of c.expect.panels ?? []) expect(PANEL_NAMES as readonly string[], `case ${c.id}`).toContain(panel);
      expect((c.expect.panels ?? []).length, `case ${c.id}`).toBeLessThanOrEqual(MAX_PANELS);
      // Panels only make sense when the dashboard is one of the right tools.
      if (c.expect.panels) expect([...c.expect.tool, ...(c.expect.then ?? [])], `case ${c.id}`).toContain("show_sales_dashboard");
    }
  });
});

describe("the step 19 dashboard set", () => {
  const cases = dashboardCases.cases as Case[];

  it("has 20 cases, each with a reason", () => {
    expect(cases).toHaveLength(20);
    for (const c of cases) expect(c.reason?.length, `case ${c.id}`).toBeGreaterThan(10);
  });

  it("never expects a tool that writes on the dashboard page, or the model to approve on its own", () => {
    for (const c of cases) {
      const chain = [...c.expect.tool, ...(c.expect.then ?? [])];
      if (c.widget === DASHBOARD_URI) expect(chain.filter((t) => /create|add_to|submit|approve|clear/.test(t)), `case ${c.id}`).toEqual([]);
      expect(chain, `case ${c.id}`).not.toContain("approve_report");
    }
  });

  it("never looks an id up with a tool that opens a table or chart before a write", () => {
    for (const c of cases) {
      const chain = [...c.expect.tool, ...(c.expect.then ?? [])];
      const write = chain.findIndex((t) => /create_order|add_to_draft/.test(t));
      if (write > 0) expect(chain.slice(0, write).filter((t) => t === "list_orders" || t === "get_sales_summary"), `case ${c.id}`).toEqual([]);
    }
  });
});
