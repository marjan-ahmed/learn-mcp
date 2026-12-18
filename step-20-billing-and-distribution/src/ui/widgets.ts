import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
// Built by `npm run build:widgets` (scripts/build-widgets.ts): one
// self-contained HTML file per widget, React and all, with no outside requests.
// Wrangler imports .html files as text, so the page ships inside the Worker:
// no Assets binding, no extra fetch, and the page can't drift from the code.
import dashboardHtml from "../../dist/widgets/dashboard.html";
import orderFormHtml from "../../dist/widgets/order-form.html";
import ordersTableHtml from "../../dist/widgets/orders-table.html";
import planUsageHtml from "../../dist/widgets/plan-usage.html";
import salesChartHtml from "../../dist/widgets/sales-chart.html";
import taskStatusHtml from "../../dist/widgets/task-status.html";

// The ui:// address a tool names in _meta.ui.resourceUri. The host reads it,
// fetches the page with resources/read and shows it in a sandboxed iframe.
// The version in the path changes when the page changes in a way old hosts'
// caches must not keep (Claude Desktop caches these pages hard).
export const ORDERS_TABLE_URI = "ui://stockroom/orders-table-v1.html";
export const SALES_CHART_URI = "ui://stockroom/sales-chart-v1.html";
// v2 (step 19): the form also shows a draft order, for view_draft.
export const ORDER_FORM_URI = "ui://stockroom/order-form-v2.html";
export const TASK_STATUS_URI = "ui://stockroom/task-status-v2.html";
// Step 19: the panels show_sales_dashboard chose (DESIGN.md).
export const DASHBOARD_URI = "ui://stockroom/dashboard-v1.html";
// Step 20: the plan and the month's usage, with no checkout inside it.
export const PLAN_USAGE_URI = "ui://stockroom/plan-usage-v1.html";

// Every widget page is the same static file for every company: it holds no
// data at all. Data reaches it only through tool results, and every tool call
// (including the ones the page makes itself) goes through the caller's token
// and resolveTenant, like any other call.
// Deny-all: the page loads nothing from outside. Its scripts, styles and fonts
// are inlined, and it gets data only from tool calls. Hosts read this from the
// resources/read item (and from resources/list as a fallback), so it goes on both.
const WIDGET_META = {
  ui: {
    csp: { connectDomains: [], resourceDomains: [] },
    prefersBorder: true,
  },
};

type Widget = { name: string; description: string; uri: string; html: string };

const WIDGETS: Widget[] = [
  {
    name: "Orders table",
    description: "Table component: the signed-in company's individual orders, newest first, with a button to load more. Shown by list_orders. Choose it when the user wants to see or find particular orders (by date, customer or product); for totals, trends or rankings choose the sales chart instead.",
    uri: ORDERS_TABLE_URI,
    html: ordersTableHtml,
  },
  {
    name: "Sales chart",
    description: "KPI cards (revenue, orders, average order) plus a chart component: columns over time for months, ranked bars for products or customers, with the exact figures underneath. Shown by get_sales_summary. Choose it for one trend or one ranking; for several views on one screen choose the sales dashboard.",
    uri: SALES_CHART_URI,
    html: salesChartHtml,
  },
  {
    name: "Order form",
    description: "Form component: the receipt of a saved order (a table with its total) and a form to record another, or a draft order that isn't saved yet. Shown by create_order and view_draft. Choose it only when the user is recording or building an order; it is never part of a report or dashboard.",
    uri: ORDER_FORM_URI,
    html: orderFormHtml,
  },
  {
    name: "Report progress",
    description: "Report component: the steps of a yearly sales report as they happen, then the finished report (totals, top products, top customers) and the admin's approve-and-publish step. Shown by generate_sales_report and get_report_status. Choose it for a saved, year-long report; for a quick look at a period choose the sales chart or dashboard.",
    uri: TASK_STATUS_URI,
    html: taskStatusHtml,
  },
  {
    name: "Sales dashboard",
    description: "Approved panels on one screen: KPI cards compared with the period before, charts (months as columns, rankings as bars), tables (slow movers, quiet customers, largest and recent orders) and lists (jobs in progress, recent events). Shown by show_sales_dashboard. Choose it for an overview or several views at once; the model picks the panels, the server runs every query.",
    uri: DASHBOARD_URI,
    html: dashboardHtml,
  },
  {
    name: "Plan and usage",
    description: "Meters component: the company's plan and how much of this month's tool calls, yearly reports and imported rows it has used, with the date the count starts again. Shown by get_my_plan. It only shows numbers: nothing in it pays or upgrades, which happens on Stripe's own page.",
    uri: PLAN_USAGE_URI,
    html: planUsageHtml,
  },
];

export function registerWidgetResources(server: McpServer): void {
  for (const widget of WIDGETS) {
    registerAppResource(
      server,
      widget.name,
      widget.uri,
      { description: widget.description, mimeType: RESOURCE_MIME_TYPE, _meta: WIDGET_META },
      async () => ({
        contents: [{ uri: widget.uri, mimeType: RESOURCE_MIME_TYPE, text: widget.html, _meta: WIDGET_META }],
      }),
    );
  }
}

// Step 19, found in the ChatGPT eval: after a widget showed the figures, the
// model drew them again as its own charts and tables. Every tool with a page
// ends its text with this, so the model summarises instead of redrawing.
export const ON_SCREEN = (what: string) =>
  `Where the AI app shows this ${what}, the user already sees every figure above: don't redraw them as your own chart, table, image or HTML, and don't list them again. Reply with a short summary (two or three sentences, no table) of what stands out.`;
