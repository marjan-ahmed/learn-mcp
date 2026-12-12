import { readScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { getTenant } from "../tenant";
import { forTenant } from "../db/tenant";
import { noSalesData, salesDbUnavailable } from "./errors";

// Runs the same question two ways and reports how the answers differ:
//   flat       = staging.flat_sales, the spreadsheet as it arrived (db/neon/0001).
//                It is shared demo data with no org_id: the "before" picture.
//   normalized = the 3NF tables (db/neon/0004), read for the caller's company only.
// Every statement is fixed here; the model only picks one of three names.

const COMPARISONS = ["units_per_product", "customer_copies", "revenue_total"] as const;
type Comparison = (typeof COMPARISONS)[number];

type Row = Record<string, string | number | null>;
type Result = { flat: Row[]; normalized: Row[]; differences: string[]; anomalies: string[] };

// Step 16: strict, so an argument this tool doesn't have (a company ID, say)
// is refused instead of quietly dropped.
const inputSchema = z.strictObject({
  question: z
    .enum(COMPARISONS)
    .describe(
      "units_per_product: units sold per product in each design (shows the list cells that hide products in the sheet). customer_copies: how many times each customer's details are stored, and any customer the sheet gives two cities or names (use for 'why does a customer have two cities?' and update or delete anomalies). revenue_total: rows, orders and revenue in each design (shows the money matches, and any sheet lines that never reached the tables).",
    ),
});

const cell = z.union([z.string(), z.number(), z.null()]);
const outputSchema = z.object({
  question: z.enum(COMPARISONS),
  flat: z.object({ source: z.string(), rows: z.array(z.record(z.string(), cell)) }),
  normalized: z.object({ source: z.string(), rows: z.array(z.record(z.string(), cell)) }),
  differences: z.array(z.string()).describe("Where the two answers differ, and why."),
  anomalies: z.array(z.string()).describe("Problems in the flat design that the normalized design prevents."),
});

const SOURCES = {
  flat: "staging.flat_sales (the original spreadsheet, shared demo data)",
  normalized: "customers, products, orders, order_items (your company's rows)",
};

export function registerCompareDesigns(server: McpServer): void {
  server.registerTool(
    "compare_designs",
    {
      scopeChallenge: readScope(),
      title: "Compare the flat sheet with the normalized tables",
      description:
        "The original flat sales spreadsheet (staging.flat_sales, shared demo data: one row per order line, with the customer and product details retyped on every row) is stored on this server. Call this tool instead of asking the user for the sheet. It runs one of three questions against that spreadsheet and against the signed-in user's company's normalized tables, then reports the differences and the anomalies the flat design causes. Use it for any question about the old or flat spreadsheet: repeated or duplicated customer details, a customer with two cities or other conflicting values, update, insert or delete anomalies, products hidden in list cells, or why the data was normalized into tables. For a customer with two cities, use customer_copies. It is for explaining normalization only; for real business numbers use answer_business_question. Read-only; takes no SQL and no company ID.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }) => {
      const tenant = getTenant();
      const { orgId } = tenant;

      let result: Result | "empty";
      try {
        result = await forTenant(tenant, async (client) => {
          // Nothing to compare if this company was never seeded.
          const { rows } = await client.query<{ orders: number }>(COMPARE_SQL.orderCount, [orgId]);
          if (rows[0]!.orders === 0) return "empty";
          return RUNNERS[question](client, orgId);
        });
      } catch (err) {
        return salesDbUnavailable("compare_designs", err);
      }
      if (result === "empty") return noSalesData(orgId, "compare_designs");

      const text =
        `Comparing ${question}: flat sheet vs your normalized tables.\n` +
        `Differences:\n${result.differences.map((d) => `- ${d}`).join("\n")}\n` +
        `Anomalies in the flat design:\n${result.anomalies.map((a) => `- ${a}`).join("\n")}`;

      return {
        content: [{ type: "text", text }],
        structuredContent: {
          question,
          flat: { source: SOURCES.flat, rows: result.flat },
          normalized: { source: SOURCES.normalized, rows: result.normalized },
          differences: result.differences,
          anomalies: result.anomalies,
        },
      };
    },
  );
}

// Every statement, fixed here and exported for test/query-scope.test.ts.
// flat* and cityConflicts read only staging.flat_sales, the shared demo sheet
// (no org_id, not a tenant table: every company sees the same "before"
// picture). Every statement that reads a business table names the company
// ($1), and runs inside forTenant, so row-level security applies too.
export const COMPARE_SQL = {
  orderCount: "SELECT count(*)::int AS orders FROM orders WHERE org_id = $1",
  flatUnits: `SELECT product_name AS product, sum(quantity)::int AS units
  FROM staging.flat_sales GROUP BY product_name ORDER BY product_name`,
  normUnits: `SELECT pr.name AS product, sum(i.quantity)::int AS units
  FROM order_items i
  JOIN products pr ON pr.org_id = i.org_id AND pr.product_id = i.product_id
  WHERE i.org_id = $1
  GROUP BY pr.name ORDER BY pr.name`,
  flatCopies: `SELECT customer_email AS email, min(customer_name) AS customer, count(*)::int AS copies,
  count(DISTINCT customer_city)::int AS cities, count(DISTINCT customer_name)::int AS names
  FROM staging.flat_sales GROUP BY customer_email ORDER BY copies DESC, email`,
  normCustomers: `SELECT email, name AS customer, city FROM customers WHERE org_id = $1 ORDER BY name`,
  cityConflicts: `SELECT customer_email AS email, min(customer_name) AS customer, customer_city AS city, count(*)::int AS rows,
  string_agg(DISTINCT order_id::text, ', ') AS order_ids
  FROM staging.flat_sales
  WHERE customer_email IN (SELECT customer_email FROM staging.flat_sales
                           GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1)
  GROUP BY customer_email, customer_city
  ORDER BY customer_email, rows DESC`,
  flatTotals: `SELECT count(*)::int AS rows, count(DISTINCT order_id)::int AS orders,
  round(sum(unit_price * quantity), 2)::float8 AS revenue,
  (count(*) FILTER (WHERE product_name LIKE '%,%'))::int AS list_cells
  FROM staging.flat_sales`,
  normTotals: `SELECT count(*)::int AS rows, count(DISTINCT order_id)::int AS orders,
  round(sum(quantity * unit_price), 2)::float8 AS revenue
  FROM order_items WHERE org_id = $1`,
  missingLines: `SELECT count(*)::int AS lines, coalesce(round(sum(unit_price * quantity), 2), 0)::float8 AS amount,
  string_agg(DISTINCT order_id::text, ', ') AS order_ids
  FROM staging.flat_sales f
  WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.org_id = $1 AND o.order_id = f.order_id)`,
} as const;

const RUNNERS: Record<Comparison, (client: Client, orgId: string) => Promise<Result>> = {
  // A product typed into a list cell ("Copy Paper A4 (ream), Packing Tape (6 rolls)")
  // is invisible to a GROUP BY on product_name, so the flat sheet undercounts it.
  async units_per_product(client, orgId) {
    const flat = await client.query<{ product: string; units: number }>(COMPARE_SQL.flatUnits);
    const norm = await client.query<{ product: string; units: number }>(COMPARE_SQL.normUnits, [orgId]);
    const flatUnits = new Map(flat.rows.map((r) => [r.product, r.units]));
    const listCells = flat.rows.filter((r) => r.product.includes(","));

    const differences = norm.rows
      .filter((r) => (flatUnits.get(r.product) ?? 0) !== r.units)
      .map((r) => `${r.product}: ${flatUnits.get(r.product) ?? 0} units in the flat sheet, ${r.units} in your tables.`);
    if (differences.length === 0) differences.push("Every product has the same units in both designs.");

    const anomalies = listCells.map(
      (r) => `"${r.product}" is one cell holding several products (${r.units} units), so a per-product count misses them. This breaks 1NF (one value per cell).`,
    );
    if (anomalies.length === 0) anomalies.push("No list cells in the sheet right now, but nothing in the flat design stops someone typing one.");

    return {
      flat: flat.rows.slice(0, 20),
      normalized: norm.rows.slice(0, 20),
      differences: differences.slice(0, 20),
      anomalies,
    };
  },

  // The flat sheet stores a customer's name and city on every one of their
  // rows; the normalized design stores them once, in customers.
  async customer_copies(client, orgId) {
    const flat = await client.query<{ email: string; customer: string; copies: number; cities: number; names: number }>(COMPARE_SQL.flatCopies);
    const norm = await client.query<{ email: string; customer: string; city: string }>(COMPARE_SQL.normCustomers, [orgId]);
    const flatCopies = flat.rows.reduce((sum, r) => sum + r.copies, 0);
    const inBoth = new Set(norm.rows.map((r) => r.email));

    const differences = [
      `The flat sheet stores customer details ${flatCopies} times for ${flat.rows.length} customers; your customers table stores each of your ${norm.rows.length} customers once.`,
    ];
    const sheetOnly = flat.rows.filter((r) => !inBoth.has(r.email)).map((r) => r.customer);
    if (sheetOnly.length > 0) differences.push(`In the sheet but not in your customers: ${sheetOnly.join(", ")}.`);

    // Customers the sheet already contradicts itself about: the same email
    // with more than one city, and how many rows say each city.
    const conflicts = await client.query<{ email: string; customer: string; city: string; rows: number; order_ids: string }>(COMPARE_SQL.cityConflicts);
    const anomalies: string[] = [];
    for (const email of new Set(conflicts.rows.map((r) => r.email))) {
      const cities = conflicts.rows.filter((r) => r.email === email);
      const listed = cities
        .map((c) => `${c.city} on ${c.rows} row${c.rows === 1 ? "" : "s"}${c.rows <= 3 ? ` (order ${c.order_ids})` : ""}`)
        .join(", ");
      const mine = norm.rows.find((r) => r.email === email);
      anomalies.push(
        `Two cities for one customer: the sheet gives ${cities[0]!.customer} (${email}) ${cities.length} cities: ${listed}. ` +
          `Nothing in a flat sheet stops this, because the city is retyped on every row. ` +
          (mine ? `Your customers table keeps one city for them (${mine.city}), in one row.` : `Your customers table would keep one city for them, in one row.`),
      );
    }

    const top = flat.rows[0];
    anomalies.push(
      top
        ? `Update anomaly: changing ${top.customer}'s city in the sheet means editing ${top.copies} rows; miss one and they live in two cities. In your tables it is one row.`
        : "The flat sheet is empty.",
      "Delete anomaly: in the sheet, deleting a customer's only order deletes the customer too. In your tables the customer row stays.",
    );
    for (const r of flat.rows.filter((x) => x.names > 1)) anomalies.push(`${r.email} has ${r.names} different names in the sheet.`);

    return {
      flat: flat.rows.slice(0, 20).map(({ email: _email, ...r }) => r),
      normalized: norm.rows.slice(0, 20).map((r) => ({ customer: r.customer, city: r.city, copies: 1 })),
      differences,
      anomalies,
    };
  },

  // Totals: the money must match even though the row counts differ.
  async revenue_total(client, orgId) {
    const flat = await client.query<{ rows: number; orders: number; revenue: number; list_cells: number }>(COMPARE_SQL.flatTotals);
    const norm = await client.query<{ rows: number; orders: number; revenue: number }>(COMPARE_SQL.normTotals, [orgId]);
    // Sheet lines whose order never reached this company's tables.
    const missing = await client.query<{ lines: number; amount: number; order_ids: string | null }>(COMPARE_SQL.missingLines, [orgId]);
    const f = flat.rows[0]!;
    const n = norm.rows[0]!;
    const m = missing.rows[0]!;
    const gap = Math.round((f.revenue - n.revenue) * 100) / 100;

    const differences = [
      `Rows: ${f.rows} in the flat sheet, ${n.rows} order lines in your tables. ${f.list_cells} sheet rows hold several products in one cell; splitting them gives one line per product.`,
      gap === 0
        ? `Revenue: ${f.revenue} in both, so normalizing moved data without losing or inventing any.`
        : m.lines > 0 && Math.round(m.amount * 100) / 100 === gap
          ? `Revenue: ${f.revenue} in the flat sheet, ${n.revenue} in your tables, a difference of ${gap}. The sheet has ${m.lines} line${m.lines === 1 ? "" : "s"} (order ${m.order_ids}) added after the normalized tables were loaded, so they were never moved into your tables. Everything else matches exactly.`
          : `Revenue: ${f.revenue} in the flat sheet, ${n.revenue} in your tables, a difference of ${gap}. Your company's data is not an exact copy of the demo sheet.`,
      `Orders: ${f.orders} in the flat sheet, ${n.orders} in your tables.`,
    ];
    const anomalies = [
      `${f.list_cells} rows have a combined price for several products, so "price per product" cannot be read from them.`,
      "Each row repeats the customer and product details, so the same fact can disagree with itself.",
    ];

    return {
      flat: [{ rows: f.rows, orders: f.orders, revenue: f.revenue, list_cells: f.list_cells }],
      normalized: [{ rows: n.rows, orders: n.orders, revenue: n.revenue }],
      differences,
      anomalies,
    };
  },
};
