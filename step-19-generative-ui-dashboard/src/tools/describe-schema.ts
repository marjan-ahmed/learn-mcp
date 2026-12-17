import { readScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getTenant } from "../tenant";
import { forTenant } from "../db/tenant";
import { salesDbUnavailable } from "./errors";

// The business tables the tools read (db/neon/0004), with one line each on
// what a row means. Only these are described: the staging tables are the raw
// import, and schema_migrations is bookkeeping, not business data.
const TABLES = {
  customers: "One row per customer (a business that buys from you).",
  categories: "One row per product category.",
  products: "One row per product, with today's catalog price.",
  orders: "One row per order: who ordered and when.",
  order_items: "One row per product in an order, with the quantity and the price charged on that sale.",
} as const;
const TABLE_NAMES = Object.keys(TABLES) as [keyof typeof TABLES, ...(keyof typeof TABLES)[]];

// Three fixed, read-only statements. The table list is a parameter ($1), and
// the row counts take the caller's company as $1, so they count only its rows
// (and row-level security would hide any other company's rows anyway).
// COUNTS_SQL is exported for test/query-scope.test.ts.
const COLUMNS_SQL = `
  SELECT table_name, column_name, data_type, is_nullable = 'YES' AS nullable
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = ANY($1::text[])
  ORDER BY table_name, ordinal_position`;

const CONSTRAINTS_SQL = `
  SELECT rel.relname AS table_name, con.contype AS kind, pg_get_constraintdef(con.oid) AS definition
  FROM pg_constraint con
  JOIN pg_class rel     ON rel.oid = con.conrelid
  JOIN pg_namespace ns  ON ns.oid = rel.relnamespace
  WHERE ns.nspname = 'public' AND rel.relname = ANY($1::text[]) AND con.contype IN ('p', 'f', 'u', 'c')
  ORDER BY rel.relname, con.contype, con.conname`;

export const COUNTS_SQL = `
  SELECT 'customers' AS table_name, count(*)::int AS rows FROM customers WHERE org_id = $1
  UNION ALL SELECT 'categories', count(*)::int FROM categories WHERE org_id = $1
  UNION ALL SELECT 'products', count(*)::int FROM products WHERE org_id = $1
  UNION ALL SELECT 'orders', count(*)::int FROM orders WHERE org_id = $1
  UNION ALL SELECT 'order_items', count(*)::int FROM order_items WHERE org_id = $1`;

// Step 16: strict, so an argument this tool doesn't have (a company ID, say)
// is refused instead of quietly dropped.
const inputSchema = z.strictObject({
  table: z
    .enum(TABLE_NAMES)
    .optional()
    .describe("Describe just this table. Leave out to describe all five."),
});

const tableSchema = z.object({
  name: z.string(),
  meaning: z.string().describe("What one row of this table is."),
  rowsInYourCompany: z.number().int(),
  columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
  primaryKey: z.string().nullable(),
  foreignKeys: z.array(z.string()),
  unique: z.array(z.string()),
  checks: z.array(z.string()),
});
const outputSchema = z.object({
  tables: z.array(tableSchema),
  note: z.string(),
});

const NOTE =
  "Every primary key and every foreign key includes org_id, so each row belongs to one company and can only point at rows of the same company. org_id is never shown to or chosen by you: the server sets it from the signed-in user. Revenue is order_items.quantity x order_items.unit_price (the price charged on that sale), not products.price.";

export function registerDescribeSchema(server: McpServer): void {
  server.registerTool(
    "describe_schema",
    {
      scopeChallenge: readScope(),
      title: "Describe my company's sales tables",
      description:
        "Describes the sales database: its five tables (customers, categories, products, orders, order_items), each table's columns and types, primary key, foreign keys, unique and check rules, and how many rows the signed-in user's company has in each. Use it when the user asks what data exists or how it is organised, or when you need a table or column name to explain an answer. It is not a first step for every question: the other tools already know the schema. Every key includes org_id, the company, which the server sets from the signed-in user. Read-only; takes no SQL and no company ID.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ table }) => {
      const tenant = getTenant();
      const names = table ? [table] : TABLE_NAMES;

      let found;
      try {
        found = await forTenant(tenant, async (client) => ({
          columns: await client.query<{ table_name: string; column_name: string; data_type: string; nullable: boolean }>(COLUMNS_SQL, [names]),
          constraints: await client.query<{ table_name: string; kind: string; definition: string }>(CONSTRAINTS_SQL, [names]),
          counts: await client.query<{ table_name: string; rows: number }>(COUNTS_SQL, [tenant.orgId]),
        }));
      } catch (err) {
        return salesDbUnavailable("describe_schema", err);
      }
      const { columns, constraints, counts } = found;

      const tables = names.map((name) => {
        const mine = constraints.rows.filter((c) => c.table_name === name);
        const defs = (kind: string) => mine.filter((c) => c.kind === kind).map((c) => c.definition);
        return {
          name,
          meaning: TABLES[name],
          rowsInYourCompany: counts.rows.find((c) => c.table_name === name)?.rows ?? 0,
          columns: columns.rows
            .filter((c) => c.table_name === name)
            .map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.nullable })),
          primaryKey: defs("p")[0] ?? null,
          foreignKeys: defs("f"),
          unique: defs("u"),
          checks: defs("c"),
        };
      });

      const text = tables
        .map(
          (t) =>
            `${t.name} (${t.rowsInYourCompany} rows in your company): ${t.meaning}\n` +
            `  columns: ${t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? "" : " not null"}`).join(", ")}\n` +
            `  ${t.primaryKey ?? "no primary key"}` +
            t.foreignKeys.map((f) => `\n  ${f}`).join("") +
            t.unique.map((u) => `\n  ${u}`).join(""),
        )
        .join("\n\n");

      return {
        content: [{ type: "text", text: `${text}\n\n${NOTE}` }],
        structuredContent: { tables, note: NOTE },
      };
    },
  );
}
