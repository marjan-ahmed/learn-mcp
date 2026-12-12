import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
// Built by `npm run build:widgets` (scripts/build-widgets.ts): one
// self-contained HTML file per widget, React and all, with no outside requests.
// Wrangler imports .html files as text, so the page ships inside the Worker:
// no Assets binding, no extra fetch, and the page can't drift from the code.
import orderFormHtml from "../../dist/widgets/order-form.html";
import ordersTableHtml from "../../dist/widgets/orders-table.html";
import salesChartHtml from "../../dist/widgets/sales-chart.html";
import taskStatusHtml from "../../dist/widgets/task-status.html";

// The ui:// address a tool names in _meta.ui.resourceUri. The host reads it,
// fetches the page with resources/read and shows it in a sandboxed iframe.
// The version in the path changes when the page changes in a way old hosts'
// caches must not keep (Claude Desktop caches these pages hard).
export const ORDERS_TABLE_URI = "ui://stockroom/orders-table-v1.html";
export const SALES_CHART_URI = "ui://stockroom/sales-chart-v1.html";
export const ORDER_FORM_URI = "ui://stockroom/order-form-v1.html";
export const TASK_STATUS_URI = "ui://stockroom/task-status-v1.html";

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
    description: "A table of the signed-in company's orders, newest first, with a button to load more. Shown with list_orders results: use it to browse or find individual orders.",
    uri: ORDERS_TABLE_URI,
    html: ordersTableHtml,
  },
  {
    name: "Sales chart",
    description: "A chart of the signed-in company's sales by month, product or customer. Shown with get_sales_summary results: use it for trends, rankings and comparisons.",
    uri: SALES_CHART_URI,
    html: salesChartHtml,
  },
  {
    name: "Order form",
    description: "A receipt for a saved order, and a form to record another one. Shown with create_order results: use it when the user is recording orders.",
    uri: ORDER_FORM_URI,
    html: orderFormHtml,
  },
  {
    name: "Report progress",
    description: "The steps of a yearly sales report as they happen, then the finished report with its totals, top products and top customers. Shown with generate_sales_report: use it when the user asks for a yearly report.",
    uri: TASK_STATUS_URI,
    html: taskStatusHtml,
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
