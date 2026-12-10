// Copies the demo company's sales data (loaded by db/neon/0004) into a real
// company, so that company's signed-in users see it through the tools.
//
//   npm run db:seed -- <orgId>                       -> into the dev branch (.env.migrations)
//   DATABASE_URL=... npm run db:seed -- <orgId>      -> into another branch (e.g. step-09)
//
// <orgId> is your company's Better Auth organization id. It lives in D1, so sign
// in to this step's server once (a personal company is created for you), then
// find it with (use --local for `npm run dev`, --remote for the deployed Worker):
//   npx wrangler d1 execute learn-mcp-step-09-auth --remote --command
//     "SELECT o.id, o.name, u.email FROM organization o
//      JOIN member m ON m.organizationId = o.id JOIN user u ON u.id = m.userId"
//
// Safe to run twice: rows that are already there are skipped (ON CONFLICT DO
// NOTHING), and everything happens in one transaction, so it copies all or nothing.
//
// Row-level security (db/neon/0007): every business table shows and accepts
// only the rows of the company in app.tenant_id, set per transaction. So one
// statement can no longer read the demo company and write yours. Instead, in
// one transaction: set the company to the demo and read its rows, then set it
// to yours and insert them. The owner running this has BYPASSRLS today (it was
// made in the Neon console), so it would see everything anyway; setting the
// company keeps this script correct the day it doesn't, and means it never
// relies on bypassing the policies.
import pg from "pg";

const DEMO_ORG = "org_demo_stockroom";

const orgId = process.argv[2];
// Better Auth ids are short strings of letters, digits, "_" and "-".
if (!orgId || !/^[A-Za-z0-9_-]{1,100}$/.test(orgId)) {
  console.error("Usage: npm run db:seed -- <orgId>   (your company's id from D1; see the comment at the top of this file)");
  process.exit(1);
}
if (orgId === DEMO_ORG) {
  console.error(`${DEMO_ORG} is the demo company itself; pass your own company's id.`);
  process.exit(1);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Put the owner's connection string for your dev branch in .env.migrations (see .env.example).");
  process.exit(1);
}

// In the order the foreign keys need: a product needs its category, an order
// needs its customer, an order line needs its order and product. Each table is
// read from the demo company, then written to the target with org_id swapped:
// all its rows in ONE statement, one array per column (unnest). Every value is
// a parameter, never pasted into the SQL.
const tables: Array<{ table: string; read: string; write: string; columns: string[] }> = [
  {
    table: "categories",
    read: "SELECT category_id, name FROM categories WHERE org_id = $1",
    write: `INSERT INTO categories (org_id, category_id, name)
            SELECT $1, * FROM unnest($2::int[], $3::text[]) ON CONFLICT DO NOTHING`,
    columns: ["category_id", "name"],
  },
  {
    table: "customers",
    read: "SELECT customer_id, name, email, city FROM customers WHERE org_id = $1",
    write: `INSERT INTO customers (org_id, customer_id, name, email, city)
            SELECT $1, * FROM unnest($2::int[], $3::text[], $4::text[], $5::text[]) ON CONFLICT DO NOTHING`,
    columns: ["customer_id", "name", "email", "city"],
  },
  {
    table: "products",
    // description comes too, and it is not optional: 0010 writes one plain
    // sentence per sample product, find_products searches those sentences, and
    // npm run embed only embeds products that already have one. Copy the rows
    // without it and a re-seeded company has products nobody can search -
    // embed prints "none with a description, nothing to embed" and search by
    // meaning silently returns nothing.
    read: "SELECT product_id, category_id, name, price, description FROM products WHERE org_id = $1",
    write: `INSERT INTO products (org_id, product_id, category_id, name, price, description)
            SELECT $1, * FROM unnest($2::int[], $3::int[], $4::text[], $5::numeric[], $6::text[]) ON CONFLICT DO NOTHING`,
    columns: ["product_id", "category_id", "name", "price", "description"],
  },
  {
    table: "orders",
    read: "SELECT order_id, customer_id, order_date::text AS order_date FROM orders WHERE org_id = $1",
    write: `INSERT INTO orders (org_id, order_id, customer_id, order_date)
            SELECT $1, * FROM unnest($2::int[], $3::int[], $4::date[]) ON CONFLICT DO NOTHING`,
    columns: ["order_id", "customer_id", "order_date"],
  },
  {
    table: "order_items",
    read: "SELECT order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = $1",
    write: `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
            SELECT $1, * FROM unnest($2::int[], $3::int[], $4::int[], $5::numeric[]) ON CONFLICT DO NOTHING`,
    columns: ["order_id", "product_id", "quantity", "unit_price"],
  },
];

const client = new pg.Client({ connectionString: url });
client.on("error", (err) => console.error("connection error:", err.message));
await client.connect();

// set_config(..., true): local to this transaction, gone at COMMIT/ROLLBACK.
const setCompany = (org: string) => client.query("SELECT set_config('app.tenant_id', $1, true)", [org]);

try {
  await client.query("BEGIN");
  try {
    // 1. Read the demo company's rows, as the demo company.
    await setCompany(DEMO_ORG);
    const demo = new Map<string, Record<string, unknown>[]>();
    for (const t of tables) demo.set(t.table, (await client.query(t.read, [DEMO_ORG])).rows);

    // 2. Write them into the target company, as the target company.
    await setCompany(orgId);
    for (const t of tables) {
      const rows = demo.get(t.table)!;
      const result = await client.query(t.write, [orgId, ...t.columns.map((c) => rows.map((r) => r[c]))]);
      console.log(`${t.table}: ${result.rowCount ?? 0} row(s) copied`);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw new Error(`Seeding failed, so nothing was copied: ${(err as Error).message}`);
  }
  console.log(`Done: company ${orgId} now has the demo sales data.`);
} finally {
  await client.end();
}
