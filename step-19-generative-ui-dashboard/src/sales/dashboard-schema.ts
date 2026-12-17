import { z } from "zod";

// The dashboard's contract, in one place (step 19, DESIGN.md section 2).
//
//   - PANELS is the catalog the model chooses from: each panel's name and the
//     description it reads when deciding. show_sales_dashboard (prompt 4)
//     builds its input enum and descriptions from it.
//   - dashboardOutputSchema is what that tool returns. The tool validates its
//     result against it, and the Dashboard widget imports the TypeScript type
//     (type-only, so no Zod reaches the widget bundle).
//
// Like summary-schema.ts it imports only Zod, so the widget's TypeScript
// project (DOM types, no Worker types) can read it safely.

// ---- The panel catalog -------------------------------------------------------

// Each panel is drawn by one component, and the server runs one fixed query
// for it. The model picks panels; it can't add a panel, a column or a query.
export const PANELS = {
  kpis: {
    kind: "kpis",
    title: "Key figures",
    description: "Revenue, orders and average order value for the period, each compared with the period before. Start most overviews with it.",
  },
  revenue_trend: {
    kind: "chart",
    title: "Revenue by month",
    description: "Revenue month by month across the period, as columns. Use for trends: 'how are we trending', 'month by month'.",
  },
  top_products: {
    kind: "chart",
    title: "Top products",
    description: "The best-selling products by revenue, best first, each with its revenue in the period before. Use for 'what sells', 'best products'.",
  },
  top_customers: {
    kind: "chart",
    title: "Top customers",
    description: "The customers with the most revenue, best first, each with the period before. Use for 'who buys the most', 'best customers'.",
  },
  revenue_by_category: {
    kind: "chart",
    title: "Revenue by category",
    description: "Revenue split by product category, largest first. Use for 'which categories', 'where do sales come from'.",
  },
  revenue_by_city: {
    kind: "chart",
    title: "Revenue by city",
    description: "Revenue split by customer city, largest first. Use for 'which cities', 'where are our customers'.",
  },
  slow_movers: {
    kind: "table",
    title: "Slow-moving products",
    description: "Products that sold least (or not at all) in the period. Use for 'what isn't selling', clearance and restocking questions.",
  },
  inactive_customers: {
    kind: "table",
    title: "Customers who have gone quiet",
    description: "Customers with no orders in the period who ordered before it. Use for 'who stopped buying', win-back questions.",
  },
  largest_orders: {
    kind: "table",
    title: "Largest orders",
    description: "The biggest orders in the period by total, with the company's attention threshold marked. Use for 'big orders', 'anything unusual'.",
  },
  recent_orders: {
    kind: "table",
    title: "Recent orders",
    description: "The newest orders, newest first. Use in a daily overview; for browsing or filtering orders call list_orders instead.",
  },
  running_jobs: {
    kind: "jobs",
    title: "Imports and reports in progress",
    description: "Bulk order imports and sales reports that are queued, running or waiting for approval. Use in a daily overview.",
  },
  recent_events: {
    kind: "events",
    title: "Recent activity",
    description: "The latest business events (new orders, monthly target reached). Use in a daily overview.",
  },
} as const;

export type PanelName = keyof typeof PANELS;
export const PANEL_NAMES = Object.keys(PANELS) as [PanelName, ...PanelName[]];
export const MAX_PANELS = 6; // Marjan's decision on DESIGN.md: at most 6 per call
export const MAX_PANEL_ROWS = 24; // a summary, not a table dump

// ---- What each kind of panel carries -------------------------------------------

const amountOrCount = z.enum(["amount", "count"]);

const kpisData = z.object({
  kind: z.literal("kpis"),
  items: z
    .array(
      z.object({
        label: z.string(),
        value: z.number().nullable(),
        previous: z.number().nullable().describe("The same figure for the period before; null when not compared."),
        format: amountOrCount,
      }),
    )
    .max(4),
});

const chartData = z.object({
  kind: z.literal("chart"),
  variant: z.enum(["columns", "ranked"]).describe("columns: over time (months). ranked: best first."),
  rows: z
    .array(
      z.object({
        key: z.string(),
        // For columns, a month "YYYY-MM" the widget formats; otherwise a name (record text).
        label: z.string(),
        detail: z.string().nullable().describe("A second detail after the name, such as a category or city."),
        value: z.number(),
        previous: z.number().nullable(),
      }),
    )
    .max(MAX_PANEL_ROWS),
});

const tableData = z.object({
  kind: z.literal("table"),
  columns: z
    .array(
      z.object({
        key: z.string(),
        header: z.string(),
        format: z.enum(["text", "amount", "count", "date", "id"]).describe("id: a record number shown as #1042, never with separators."),
      }),
    )
    .min(1)
    .max(6),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))).max(MAX_PANEL_ROWS),
  // Rows whose amount column is at or above this are marked (largest_orders).
  highlight_at: z.number().nullable(),
});

const jobsData = z.object({
  kind: z.literal("jobs"),
  items: z
    .array(
      z.object({
        id: z.string(),
        type: z.enum(["import", "report"]),
        status: z.string(),
        title: z.string(),
        detail: z.string().nullable(),
      }),
    )
    .max(MAX_PANEL_ROWS),
});

const eventsData = z.object({
  kind: z.literal("events"),
  items: z
    .array(
      z.object({
        id: z.string(),
        type: z.string(),
        at: z.string().describe("ISO timestamp"),
        summary: z.string(),
      }),
    )
    .max(MAX_PANEL_ROWS),
});

export const panelDataSchema = z.discriminatedUnion("kind", [kpisData, chartData, tableData, jobsData, eventsData]);

export const dashboardOutputSchema = z.object({
  period: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
  previous_period: z.object({ from: z.string(), to: z.string() }).nullable(),
  currency: z.string().nullable(),
  panels: z
    .array(
      z.object({
        panel: z.enum(PANEL_NAMES),
        title: z.string(),
        truncated: z.boolean(),
        data: panelDataSchema,
      }),
    )
    .min(1)
    .max(MAX_PANELS),
});

export type DashboardOutput = z.infer<typeof dashboardOutputSchema>;
export type DashboardPanel = DashboardOutput["panels"][number];
export type PanelData = z.infer<typeof panelDataSchema>;

// ---- What the model sends ------------------------------------------------------

// The panel list, described for the model: each name with when to choose it.
const PANEL_GUIDE = PANEL_NAMES.map((n) => `${n}: ${PANELS[n].description}`).join(" | ");

// Strict: an argument this tool doesn't have (a company ID, SQL, a column) is
// refused, not dropped. No free text anywhere: dates, a flag and panel names.
// Named periods the server works out itself, in the company's fiscal year.
export const PERIOD_PRESETS = ["this_month", "last_month", "this_quarter", "last_quarter", "this_year", "last_year"] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export const dashboardInputSchema = z.strictObject({
  period: z
    .enum(PERIOD_PRESETS)
    .optional()
    .describe(
      "A named period, worked out by the server in the company's fiscal year: this_month, this_quarter and this_year run to today; last_month, last_quarter and last_year are the whole period before. " +
        "Use it whenever the user names a period like these ('last quarter', 'this month', 'this year'); give from and to only for other dates. Leave out period, from and to for the last full calendar month.",
    ),
  from: z.iso.date().optional().describe("First day of the period, YYYY-MM-DD, only for dates that no named period covers. Not with period."),
  to: z.iso.date().optional().describe("Last day of the period, YYYY-MM-DD. Not with period."),
  compare_to_previous: z
    .boolean()
    .default(true)
    .describe("Compare kpis, top_products and top_customers with the period before: a whole month, quarter or year with the one before, and 'this month so far' with the same days of last month. Needs a period, both from and to, or none of them."),
  panels: z
    .array(z.enum(PANEL_NAMES))
    .min(1)
    .max(MAX_PANELS)
    .refine((p) => new Set(p).size === p.length, "Name each panel once.")
    .describe(`1 to ${MAX_PANELS} panels, each at most once, in the order to show them. ${PANEL_GUIDE}`),
});
export type DashboardInput = z.infer<typeof dashboardInputSchema>;
