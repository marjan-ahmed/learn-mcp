// Copies the demo company's sales data (loaded by db/neon/0004) into a real
// company, so that company's signed-in users see it through the tools.
//
//   npm run db:seed -- <orgId>                       -> into the dev branch (.dev.vars)
//   DATABASE_URL=... npm run db:seed -- <orgId>      -> into another branch (e.g. step-05)
//
// <orgId> is your company's Better Auth organization id. It lives in D1, so sign
// in to this step's server once (a personal company is created for you), then
// find it with (use --local for `npm run dev`, --remote for the deployed Worker):
//   npx wrangler d1 execute learn-mcp-step-05-auth --remote --command
//     "SELECT o.id, o.name, u.email FROM organization o
//      JOIN member m ON m.organizationId = o.id JOIN user u ON u.id = m.userId"
//
// Safe to run twice: rows that are already there are skipped (ON CONFLICT DO
// NOTHING), and everything happens in one transaction, so it copies all or nothing.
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
  console.error("DATABASE_URL is not set. Put your dev branch's connection string in .dev.vars.");
  process.exit(1);
}

// In the order the foreign keys need: a product needs its category, an order
// needs its customer, an order line needs its order and product. Each copies
// the demo rows with org_id swapped for the target company. $1 = target,
// $2 = demo; both are parameters, never pasted into the SQL.
const copies: Array<[table: string, sql: string]> = [
  ["categories", `INSERT INTO categories (org_id, category_id, name)
     SELECT $1, category_id, name FROM categories WHERE org_id = $2
     ON CONFLICT DO NOTHING`],
  ["customers", `INSERT INTO customers (org_id, customer_id, name, email, city)
     SELECT $1, customer_id, name, email, city FROM customers WHERE org_id = $2
     ON CONFLICT DO NOTHING`],
  ["products", `INSERT INTO products (org_id, product_id, category_id, name, price)
     SELECT $1, product_id, category_id, name, price FROM products WHERE org_id = $2
     ON CONFLICT DO NOTHING`],
  ["orders", `INSERT INTO orders (org_id, order_id, customer_id, order_date)
     SELECT $1, order_id, customer_id, order_date FROM orders WHERE org_id = $2
     ON CONFLICT DO NOTHING`],
  ["order_items", `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = $2
     ON CONFLICT DO NOTHING`],
];

const client = new pg.Client({ connectionString: url });
client.on("error", (err) => console.error("connection error:", err.message));
await client.connect();

try {
  await client.query("BEGIN");
  try {
    for (const [table, sql] of copies) {
      const result = await client.query(sql, [orgId, DEMO_ORG]);
      console.log(`${table}: ${result.rowCount ?? 0} row(s) copied`);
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
