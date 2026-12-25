import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { describe, expect, it } from "vitest";
import { DASHBOARD_URI, ORDER_FORM_URI, ORDERS_TABLE_URI, PLAN_USAGE_URI, SALES_CHART_URI, TASK_STATUS_URI } from "../src/ui/widgets";
import { rpc } from "./mcp";

// The MCP Apps wiring, read the way a host reads it: each tool names a ui://
// page in tools/list, and resources/read returns that page as one
// self-contained HTML file. None of this touches the sales database.

// Our own budget for one widget page (React and the ext-apps runtime are most
// of it). A page this size loads instantly in a chat; if a change pushes past
// it, find out why before raising the number.
const PAGE_BUDGET_BYTES = 600 * 1024;

// Which tool shows which page.
const WIDGETS = [
  { tool: "list_orders", uri: ORDERS_TABLE_URI },
  { tool: "get_sales_summary", uri: SALES_CHART_URI },
  { tool: "create_order", uri: ORDER_FORM_URI },
  { tool: "generate_sales_report", uri: TASK_STATUS_URI },
  // Step 19: the dashboard, and two read-only tools that reuse a page.
  { tool: "show_sales_dashboard", uri: DASHBOARD_URI },
  { tool: "view_draft", uri: ORDER_FORM_URI },
  { tool: "get_report_status", uri: TASK_STATUS_URI },
  // Step 20: the plan and the month's usage. It only shows numbers.
  { tool: "get_my_plan", uri: PLAN_USAGE_URI },
] as const;

describe("MCP Apps widgets", () => {
  it.each(WIDGETS)("$tool points to its page", async ({ tool, uri }) => {
    const reply = await rpc("tools/list", {});
    const found = reply.result.tools.find((t: { name: string }) => t.name === tool);
    expect(found._meta.ui.resourceUri).toBe(uri);
    // The text path stays: a host without screens still gets the answer.
    expect(found.outputSchema).toBeDefined();
  });

  it("no other tool names a page, and the model can still call every widget tool", async () => {
    const reply = await rpc("tools/list", {});
    const withPage = reply.result.tools.filter((t: { _meta?: { ui?: { resourceUri?: string } } }) => t._meta?.ui?.resourceUri).map((t: { name: string }) => t.name);
    expect(withPage.sort()).toEqual(WIDGETS.map((w) => w.tool).sort());
    // The widget calls these tools back through the host, so none may be
    // hidden from the app ("visibility" without "app").
    for (const t of reply.result.tools) {
      const visibility: string[] | undefined = t._meta?.ui?.visibility;
      if (visibility) expect(visibility, t.name).toContain("app");
    }
  });

  it("lists every page as an MCP Apps resource", async () => {
    const reply = await rpc("resources/list", {});
    for (const { uri } of WIDGETS) {
      const page = reply.result.resources.find((r: { uri: string }) => r.uri === uri);
      expect(page, uri).toBeDefined();
      expect(page.mimeType).toBe(RESOURCE_MIME_TYPE);
    }
  });

  it("never links a tool that writes to the dashboard page", async () => {
    const reply = await rpc("tools/list", {});
    const onDashboard = reply.result.tools.filter((t: { _meta?: { ui?: { resourceUri?: string } } }) => t._meta?.ui?.resourceUri === DASHBOARD_URI);
    expect(onDashboard.map((t: { name: string }) => t.name)).toEqual(["show_sales_dashboard"]);
    expect(onDashboard[0].annotations.readOnlyHint).toBe(true);
  });

  it.each(WIDGETS)("serves $uri as one self-contained HTML page that loads nothing from outside", async ({ uri }) => {
    const reply = await rpc("resources/read", { uri }, uri);
    const [item] = reply.result.contents;
    expect(item.uri).toBe(uri);
    expect(item.mimeType).toBe(RESOURCE_MIME_TYPE);
    expect(item.text).toContain('<div id="root"></div>');
    // Everything is inlined: no script, stylesheet or font comes from a URL.
    expect(item.text).not.toMatch(/<script[^>]+src=/i);
    expect(item.text).not.toMatch(/<link[^>]+href=/i);
    expect(item.text).not.toMatch(/@import\s+url\(/i);
    // Deny-all content security policy, declared where hosts read it.
    expect(item._meta.ui.csp).toEqual({ connectDomains: [], resourceDomains: [] });
    expect(new TextEncoder().encode(item.text).length).toBeLessThan(PAGE_BUDGET_BYTES);
  });

  it("the plan page has no checkout inside it", async () => {
    const reply = await rpc("resources/read", { uri: PLAN_USAGE_URI }, PLAN_USAGE_URI);
    const html: string = reply.result.contents[0].text;
    // It only shows numbers: no form, field or button for paying, no call to the
    // upgrade tool and no Stripe address. Paying happens on Stripe's own page.
    expect(html).not.toMatch(/<form|<input|<button|stripe\.com|upgrade_plan/i);
  });

  it("refuses a widget address it doesn't serve", async () => {
    const uri = "ui://stockroom/orders-table-v0.html";
    const reply = await rpc("resources/read", { uri }, uri);
    expect(reply.error).toBeDefined();
    expect(reply.result).toBeUndefined();
  });
});
