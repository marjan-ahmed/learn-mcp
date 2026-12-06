import { env } from "cloudflare:workers";
import { withClient } from "../src/db/client";

// Real sales data for the tests, in the Neon dev branch (DATABASE_URL from
// .dev.vars, see vitest.config.ts). Each test file makes its own throwaway
// companies (org ids from createTestUser, unique per run), fills them, and
// deletes every row of them afterwards. The demo company is only ever read.

const DEMO_ORG = "org_demo_stockroom";

export function requireDatabase(): void {
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not set. Put the Neon dev branch's connection string in .dev.vars to run the sales tests.");
  }
}

// The same copy as scripts/seed-my-company.ts, in foreign-key order.
const COPIES = [
  `INSERT INTO categories (org_id, category_id, name) SELECT $1, category_id, name FROM categories WHERE org_id = $2`,
  `INSERT INTO customers (org_id, customer_id, name, email, city) SELECT $1, customer_id, name, email, city FROM customers WHERE org_id = $2`,
  `INSERT INTO products (org_id, product_id, category_id, name, price) SELECT $1, product_id, category_id, name, price FROM products WHERE org_id = $2`,
  `INSERT INTO orders (org_id, order_id, customer_id, order_date) SELECT $1, order_id, customer_id, order_date FROM orders WHERE org_id = $2`,
  `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = $2`,
];

export async function seedFromDemo(orgId: string): Promise<void> {
  await withClient(async (client) => {
    await client.query("BEGIN");
    for (const sql of COPIES) await client.query(sql, [orgId, DEMO_ORG]);
    await client.query("COMMIT");
  });
}

// A second company with one unmistakable sale, so a test can prove its rows
// never show up for anyone else: a 999-unit order of a 9,999.00 product.
export const PROBE = { customer: "Probe Imports Ltd", city: "Probeville", product: "Probe Widget", category: "Probe Gear" };

export async function seedProbe(orgId: string): Promise<void> {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await client.query(`INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, $2)`, [orgId, PROBE.category]);
    await client.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, $2, 'buyer@probe.example', $3)`, [orgId, PROBE.customer, PROBE.city]);
    await client.query(`INSERT INTO products (org_id, product_id, category_id, name, price) VALUES ($1, 1, 1, $2, 9999)`, [orgId, PROBE.product]);
    await client.query(`INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, 1, 1, '2026-06-15')`, [orgId]);
    await client.query(`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1, 1, 999, 9999)`, [orgId]);
    await client.query("COMMIT");
  });
}

// Deletes every row of the given throwaway companies (children first).
export async function deleteCompanies(orgIds: string[]): Promise<void> {
  if (orgIds.includes(DEMO_ORG)) throw new Error("Refusing to delete the demo company.");
  await withClient(async (client) => {
    for (const table of ["order_items", "orders", "products", "customers", "categories"]) {
      // The table name is from the fixed list above, never from input.
      await client.query(`DELETE FROM ${table} WHERE org_id = ANY($1::text[])`, [orgIds]);
    }
  });
}
