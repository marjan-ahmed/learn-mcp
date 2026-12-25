import { env } from "cloudflare:workers";
import { Client } from "pg";
import { forTenant } from "../src/db/tenant";

// Real sales data for the tests, in the Neon branch (step-20; no separate dev branch), reached
// through the HYPERDRIVE binding as stockroom_app, like the Worker
// (local connection string from .env, see vitest.config.ts). Each test file makes its own throwaway
// companies (org ids from createTestUser, unique per run), fills them, and
// deletes every row of them afterwards. The demo company is only ever read.
//
// Since prompt 6 row-level security is on (db/neon/0007), so every helper here
// works through forTenant: it sets the company for the transaction exactly as
// a tool does. Without that, stockroom_app sees and writes no business rows.

export const DEMO_ORG = "org_demo_stockroom";

// The five business tables, in foreign-key order (parents first).
export const BUSINESS_TABLES = ["categories", "customers", "products", "orders", "order_items"] as const;

export function requireDatabase(): void {
  if (!env.TEST_OWNER_DATABASE_URL) {
    throw new Error("No dev database configured. Fill in .env and .env.migrations (see .env.example) to run the database tests.");
  }
}

// Step 7's second database: an enterprise company's own Neon database, reached
// through HYPERDRIVE_ENTERPRISE. A learner who has not created one yet can
// still run the rest of the suite; only the tests that need it skip.
export function enterpriseConfigured(): boolean {
  return Boolean(env.TEST_ENTERPRISE_OWNER_DATABASE_URL);
}

// The owner's connection to the enterprise database. Owner only: it bypasses
// row-level security, so it is for setup and for looking at the result from
// outside, never for a tool.
export async function withEnterpriseOwner<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  if (!env.TEST_ENTERPRISE_OWNER_DATABASE_URL) throw new Error("No enterprise database configured (TEST_ENTERPRISE_OWNER_DATABASE_URL).");
  const owner = new Client({ connectionString: env.TEST_ENTERPRISE_OWNER_DATABASE_URL });
  owner.on("error", () => {});
  await owner.connect();
  try {
    return await fn(owner);
  } finally {
    await owner.end().catch(() => {});
  }
}

// The owner's connection (.env.migrations), for tests that must look from
// outside row-level security: the catalogs, the owner's own powers, and the
// query check in test/query-scope.test.ts. The owner has BYPASSRLS (NOTES.md).
export async function withOwner<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const owner = new Client({ connectionString: env.TEST_OWNER_DATABASE_URL });
  owner.on("error", () => {});
  await owner.connect();
  try {
    return await fn(owner);
  } finally {
    await owner.end().catch(() => {});
  }
}

// Step 20: puts a company on a paid plan, the way Stripe's webhook would have
// (the server alone writes company_plans, so a test uses the owner's connection).
// Quietly does nothing when no database is configured, so tests that never
// reach Neon can still create users.
export async function grantPlan(orgId: string, plan: "pro" | "team"): Promise<void> {
  if (!env.TEST_OWNER_DATABASE_URL) return;
  await withOwner((owner) =>
    owner.query(
      `INSERT INTO company_plans (org_id, plan, status, stripe_customer_id, stripe_subscription_id, last_event_at)
       VALUES ($1, $2, 'active', $3, $4, now())
       ON CONFLICT (org_id) DO UPDATE SET plan = excluded.plan, status = 'active', updated_at = now()`,
      [orgId, plan, `cus_test_${orgId}`, `sub_test_${orgId}`],
    ),
  );
}

// deleteCompanies (below) also removes a company's plan, and many tests delete
// their companies in beforeAll and then seed them. Seeding therefore puts the
// company back on Team, unless it already has a plan: without it the old tests
// would run on Free (no reports, no imports, 200 calls) and refuse their own work.
async function ensureTeamPlan(orgId: string): Promise<void> {
  if (!env.TEST_OWNER_DATABASE_URL) return;
  await withOwner((owner) =>
    owner.query(
      `INSERT INTO company_plans (org_id, plan, status, stripe_customer_id, stripe_subscription_id, last_event_at)
       VALUES ($1, 'team', 'active', $2, $3, now())
       ON CONFLICT (org_id) DO NOTHING`,
      [orgId, `cus_test_${orgId}`, `sub_test_${orgId}`],
    ),
  );
}

// Copying one company into another under row-level security. One statement
// can't read company A and write company B any more (the policy shows only
// the company set for the transaction), so, in ONE transaction:
//   1. set the company to the demo, SELECT its rows;
//   2. set the company to the target, INSERT them, all rows of a table in one
//      parameterised statement (unnest of one array per column).
// The same steps as scripts/seed-my-company.ts.
const READ: Record<(typeof BUSINESS_TABLES)[number], string> = {
  categories: "SELECT category_id, name FROM categories WHERE org_id = $1 ORDER BY category_id",
  customers: "SELECT customer_id, name, email, city FROM customers WHERE org_id = $1 ORDER BY customer_id",
  products: "SELECT product_id, category_id, name, price FROM products WHERE org_id = $1 ORDER BY product_id",
  orders: "SELECT order_id, customer_id, order_date::text AS order_date FROM orders WHERE org_id = $1 ORDER BY order_id",
  order_items: "SELECT order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = $1 ORDER BY order_id, product_id",
};
const WRITE: Record<(typeof BUSINESS_TABLES)[number], [sql: string, columns: string[]]> = {
  categories: [
    "INSERT INTO categories (org_id, category_id, name) SELECT $1, * FROM unnest($2::int[], $3::text[])",
    ["category_id", "name"],
  ],
  customers: [
    "INSERT INTO customers (org_id, customer_id, name, email, city) SELECT $1, * FROM unnest($2::int[], $3::text[], $4::text[], $5::text[])",
    ["customer_id", "name", "email", "city"],
  ],
  products: [
    "INSERT INTO products (org_id, product_id, category_id, name, price) SELECT $1, * FROM unnest($2::int[], $3::int[], $4::text[], $5::numeric[])",
    ["product_id", "category_id", "name", "price"],
  ],
  orders: [
    "INSERT INTO orders (org_id, order_id, customer_id, order_date) SELECT $1, * FROM unnest($2::int[], $3::int[], $4::date[])",
    ["order_id", "customer_id", "order_date"],
  ],
  order_items: [
    "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, * FROM unnest($2::int[], $3::int[], $4::int[], $5::numeric[])",
    ["order_id", "product_id", "quantity", "unit_price"],
  ],
};

export async function seedFromDemo(orgId: string): Promise<void> {
  // The transaction is the target's; the demo is read first by switching the
  // setting for a moment, inside the same transaction.
  await forTenant({ orgId }, async (client) => {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [DEMO_ORG]);
    const rows: Record<string, Record<string, unknown>[]> = {};
    for (const table of BUSINESS_TABLES) rows[table] = (await client.query(READ[table], [DEMO_ORG])).rows;

    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    for (const table of BUSINESS_TABLES) {
      const [sql, columns] = WRITE[table];
      await client.query(sql, [orgId, ...columns.map((c) => rows[table]!.map((r) => r[c]))]);
    }
  });
  await ensureTeamPlan(orgId);
}

// A second company with one unmistakable sale, so a test can prove its rows
// never show up for anyone else: a 999-unit order of a 9,999.00 product.
export const PROBE = { customer: "Probe Imports Ltd", city: "Probeville", product: "Probe Widget", category: "Probe Gear" };

export async function seedProbe(orgId: string): Promise<void> {
  await forTenant({ orgId }, async (client) => {
    await client.query(`INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, $2)`, [orgId, PROBE.category]);
    await client.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, $2, 'buyer@probe.example', $3)`, [orgId, PROBE.customer, PROBE.city]);
    await client.query(`INSERT INTO products (org_id, product_id, category_id, name, price) VALUES ($1, 1, 1, $2, 9999)`, [orgId, PROBE.product]);
    await client.query(`INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, 1, 1, '2026-06-15')`, [orgId]);
    await client.query(`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1, 1, 999, 9999)`, [orgId]);
  });
  await ensureTeamPlan(orgId);
}

// Deletes every row of the given throwaway companies (children first), one
// company per transaction, each with its own company set. databaseBinding
// chooses the database: omit it for the shared one, or pass an enterprise
// binding to clean up after a router test.
//
// company_settings has no DELETE for the connector role (the tools only upsert),
// and the tenants registry is owner-only, so those two are cleaned with the
// owner's connection after the business rows.
export async function deleteCompanies(orgIds: string[], databaseBinding?: string): Promise<void> {
  if (orgIds.includes(DEMO_ORG)) throw new Error("Refusing to delete the demo company.");
  for (const orgId of orgIds) {
    await forTenant({ orgId, databaseBinding }, async (client) => {
      for (const table of [...BUSINESS_TABLES].reverse()) {
        // The table name is from the fixed list above, never from input.
        await client.query(`DELETE FROM ${table} WHERE org_id = $1`, [orgId]);
      }
    });
  }

  const enterprise = databaseBinding !== undefined && databaseBinding !== "HYPERDRIVE";
  const withDbOwner = enterprise ? withEnterpriseOwner : withOwner;
  await withDbOwner(async (owner) => {
    await owner.query("DELETE FROM company_settings WHERE org_id = ANY($1::text[])", [orgIds]);
    // The playbook (0012) is another table the tools only upsert.
    await owner.query("DELETE FROM company_playbooks WHERE org_id = ANY($1::text[])", [orgIds]);
    // Bulk imports (0014) are another table the tools only insert into.
    // import_rows (0015) first: it points at imports.
    await owner.query("DELETE FROM import_rows WHERE org_id = ANY($1::text[])", [orgIds]);
    await owner.query("DELETE FROM imports WHERE org_id = ANY($1::text[])", [orgIds]);
    // Sales reports (0016): the server never deletes one.
    await owner.query("DELETE FROM reports WHERE org_id = ANY($1::text[])", [orgIds]);
    // The event outbox (0018): saveOrder writes it with every new order.
    await owner.query("DELETE FROM event_outbox WHERE org_id = ANY($1::text[])", [orgIds]);
    // Billing (0021, step 20): the server never deletes these either.
    await owner.query("DELETE FROM company_plans WHERE org_id = ANY($1::text[])", [orgIds]);
    await owner.query("DELETE FROM checkout_sessions WHERE org_id = ANY($1::text[])", [orgIds]);
    await owner.query("DELETE FROM stripe_events WHERE org_id = ANY($1::text[])", [orgIds]);
    // The audit log (0020, step 16) is append-only for the connector role, so
    // only the owner can clear a throwaway company's rows.
    await owner.query("DELETE FROM audit_log WHERE org_id = ANY($1::text[])", [orgIds]);
    // Policy documents live in the same tenant database (0010) but are not
    // sales data, so the loop above doesn't reach them, and tools such as
    // add_policy_document write them. Their passages follow by ON DELETE
    // CASCADE, so one delete clears both tables.
    await owner.query("DELETE FROM policy_documents WHERE org_id = ANY($1::text[])", [orgIds]);
  });
  // The registry always lives in the shared database, even for an enterprise
  // company whose data is elsewhere.
  await withOwner(async (owner) => {
    await owner.query("DELETE FROM tenants WHERE org_id = ANY($1::text[])", [orgIds]);
  });
}
