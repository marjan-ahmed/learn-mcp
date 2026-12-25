import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withClient } from "../src/db/client";
import { QUESTION_NAMES } from "../src/sales/questions";
import { GROUP_BY } from "../src/sales/summary";
import { PANEL_NAMES } from "../src/sales/dashboard-schema";
import { createTestUser, type TestUser } from "./auth";
import { callTool, rpc, useToken, type ToolResult } from "./mcp";
import { BUSINESS_TABLES, deleteCompanies, PROBE, requireDatabase, seedFromDemo, seedProbe, withOwner } from "./neon";

// The data matrix (book lesson 19.12): act as ONE company against EVERY
// business table and EVERY tool, and prove nothing of another company comes
// back, and that nothing can be written into it.
//
//   A = a copy of the demo data (405 orders, 116,258.65 revenue)
//   B = the probe: one unmistakable 999 x 9,999.00 sale ("Probe Imports Ltd")
//
// Two kinds of rows:
//   tables: straight SQL as the connector role, with the company set the way
//           forTenant sets it, so the POLICIES themselves are tested;
//   tools:  real MCP calls with each company's token, so forTenant, the SQL
//           and the policies are tested together. Each tool must also return
//           A's OWN expected numbers: a tool that silently returns nothing (a
//           query outside forTenant sees no rows under RLS) fails here.
//
// The lists below are explicit, and the guard tests at the end fail when
// a new table with org_id, or a new tool, appears without a row here.

const TABLES = BUSINESS_TABLES; // categories, customers, products, orders, order_items
// Two more org_id tables that are not sales data: the tenant registry (read by
// the router) and each company's settings. The guard below makes sure they get
// the same row-level security, even though the data matrix doesn't seed them.
// Step 15 adds the event outbox.
const OPERATIONAL_TABLES = ["tenants", "company_settings", "company_playbooks", "imports", "import_rows", "reports", "event_outbox", "audit_log", "company_plans", "checkout_sessions", "stripe_events"] as const; // audit_log: step 16 (0020); the last three: step 20 (0021)
// Prompt 4 added the policy documents and the one-passage-per-rule rows that
// search_sales_policy reads. Also not sales data, so the matrix doesn't seed
// them, but the guard must still insist they carry the tenant policy: a search
// is exactly the kind of read a missing policy would let leak.
const POLICY_TABLES = ["policy_documents", "policy_passages"] as const;
const NEON_TOOLS = [
  "add_policy_document",
  "describe_schema",
  "answer_business_question",
  "compare_designs",
  "list_orders",
  "get_sales_summary",
  "search_sales_policy",
  "find_products",
  "create_order",
  "get_company_settings",
  "update_company_settings",
  "update_company_playbook",
  // Step 12: saves an imports row, then queues the rows.
  "bulk_import_orders",
  "get_import_status",
  // Step 13: saves a reports row and starts the Workflow, or reads it.
  "start_sales_report",
  // Step 14: the same run, offered as a task.
  "generate_sales_report",
  "get_report_status",
  "approve_report",
  // Step 11: these read names and prices, or save the order.
  "add_to_draft",
  "view_draft",
  "submit_draft",
  // Step 15: reads the event outbox.
  "list_recent_events",
  // Step 19: every dashboard panel, in one transaction.
  "show_sales_dashboard",
  // Step 19: the customer lookup that replaced list_orders as an id finder.
  "find_customers",
  // Step 20: reads the plan and records the Checkout session.
  "upgrade_plan",
  // Step 20: reads the plan, and the company's usage object.
  "get_my_plan",
] as const;
// Tools that never touch Neon (D1, or the user's Durable Object).
const NOT_NEON_TOOLS = ["list_company_members", "list_my_companies", "invite_member", "remove_member", "clear_draft"] as const;

const A_COUNTS = { categories: 4, customers: 13, products: 10, orders: 405, order_items: 810 };
const A_TOTALS = { orders: 405, revenue: 116258.65, average_order_value: 287.06 };
const B_TOTALS = { orders: 1, revenue: 9989001, average_order_value: 9989001 };

// Text that can only come from B's rows (9989001 = 999 x 9,999).
const B_MARKERS = [PROBE.customer, PROBE.city, PROBE.product, PROBE.category, "buyer@probe.example", "9989001"];
// Text that can only come from A's (demo) rows.
const A_MARKERS = ["Amna Traders", "Label Printer", "Packing Tape (6 rolls)", "116258.65"];

let A: TestUser;
let B: TestUser;

beforeAll(async () => {
  requireDatabase();
  A = await createTestUser("member");
  B = await createTestUser("member");
  await deleteCompanies([A.orgId, B.orgId]);
  await seedFromDemo(A.orgId);
  await seedProbe(B.orgId);
}, 120_000);

afterAll(async () => {
  await deleteCompanies([A.orgId, B.orgId]);
}, 60_000);

// One statement as stockroom_app, with the company set as forTenant sets it
// (or none, for orgId null), inside a transaction that is ALWAYS rolled back:
// even if a policy is broken, the write never lands.
async function asTenant(orgId: string | null, sql: string, params: unknown[] = []): Promise<{ code?: string; rowCount: number; rows: Record<string, unknown>[] }> {
  return withClient(async (client) => {
    await client.query("BEGIN");
    try {
      if (orgId !== null) await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const r = await client.query(sql, params);
      return { rowCount: r.rowCount ?? 0, rows: r.rows };
    } catch (err) {
      return { code: (err as { code?: string }).code ?? "no-code", rowCount: 0, rows: [] };
    } finally {
      await client.query("ROLLBACK").catch(() => {});
    }
  });
}

// A valid new row for B in each table, so the only reason an INSERT by A can
// fail is the policy (42501), not a missing parent or a bad value.
function rowForB(table: (typeof TABLES)[number]): [string, unknown[]] {
  const b = B.orgId;
  switch (table) {
    case "categories":
      return ["INSERT INTO categories (org_id, category_id, name) VALUES ($1, 99, 'Matrix Cat')", [b]];
    case "customers":
      return ["INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 99, 'Matrix Co', 'm@matrix.example', 'Matrixville')", [b]];
    case "products":
      return ["INSERT INTO products (org_id, product_id, category_id, name, price) VALUES ($1, 99, 1, 'Matrix Thing', 1)", [b]];
    case "orders":
      return ["INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, 99, 1, '2026-01-01')", [b]];
    case "order_items":
      return ["INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1, 1, 1, 1)", [b]];
  }
}

const json = (r: ToolResult) => JSON.stringify(r);
function expectNoneOf(where: string, text: string, markers: string[]) {
  for (const m of markers) expect(text, `${where} leaked "${m}"`).not.toContain(m);
}

describe("data matrix: tables (the policies)", () => {
  for (const table of TABLES) {
    it(`${table}: A sees only its own rows, none of B's`, async () => {
      const r = await asTenant(A.orgId, `SELECT count(*) FILTER (WHERE org_id = $1)::int AS mine, count(*) FILTER (WHERE org_id <> $1)::int AS others FROM ${table}`, [A.orgId]);
      expect(r.code).toBeUndefined();
      expect(r.rows[0]).toEqual({ mine: A_COUNTS[table], others: 0 });
      // Even asking for B's rows by name returns nothing.
      const asked = await asTenant(A.orgId, `SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [B.orgId]);
      expect(asked.rows[0]).toEqual({ n: 0 });
    });

    it(`${table}: A can't INSERT a row for B (new row violates row-level security policy)`, async () => {
      const [sql, params] = rowForB(table);
      const r = await asTenant(A.orgId, sql, params);
      expect(r.code, `A inserted a ${table} row for B`).toBe("42501");
      // The same row, inserted as B, is accepted, so the refusal really is the policy.
      if (table !== "order_items") expect((await asTenant(B.orgId, sql, params)).code).toBeUndefined();
    });

    it(`${table}: A can't UPDATE or DELETE B's rows, or move its own rows to B`, async () => {
      expect((await asTenant(A.orgId, `UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, [B.orgId])).rowCount).toBe(0);
      expect((await asTenant(A.orgId, `DELETE FROM ${table} WHERE org_id = $1`, [B.orgId])).rowCount).toBe(0);
      // Moving one of A's rows into B: the new version fails WITH CHECK.
      const moved = await asTenant(A.orgId, `UPDATE ${table} SET org_id = $2 WHERE ctid = (SELECT ctid FROM ${table} WHERE org_id = $1 LIMIT 1)`, [A.orgId, B.orgId]);
      expect(moved.code, `A moved a ${table} row into B`).toBe("42501");
    });

    it(`${table}: with NO company set, nothing is visible and nothing can be written`, async () => {
      expect((await asTenant(null, `SELECT count(*)::int AS n FROM ${table}`)).rows[0]).toEqual({ n: 0 });
      const [sql, params] = rowForB(table);
      expect((await asTenant(null, sql, params)).code).toBe("42501");
    });

    it(`${table}: B sees only its own rows, none of A's`, async () => {
      const r = await asTenant(B.orgId, `SELECT count(*) FILTER (WHERE org_id = $1)::int AS mine, count(*) FILTER (WHERE org_id <> $1)::int AS others FROM ${table}`, [B.orgId]);
      expect(r.rows[0]).toEqual({ mine: 1, others: 0 });
    });
  }
});

describe("data matrix: tools (forTenant + SQL + policies, end to end)", () => {
  it("describe_schema: A counts its own rows; B counts its own", async () => {
    useToken(A.token);
    const a = await callTool("describe_schema", {});
    expectNoneOf("describe_schema as A", json(a), B_MARKERS);
    expect(Object.fromEntries(a.structuredContent.tables.map((t: { name: string; rowsInYourCompany: number }) => [t.name, t.rowsInYourCompany]))).toEqual(A_COUNTS);

    useToken(B.token);
    const b = await callTool("describe_schema", {});
    for (const t of b.structuredContent.tables) expect(t.rowsInYourCompany, t.name).toBe(1);
  });

  it("answer_business_question, all ten questions: A gets its own answers and nothing of B; B nothing of A", async () => {
    useToken(A.token);
    for (const question of QUESTION_NAMES) {
      const r = await callTool("answer_business_question", { question, limit: 20 });
      expect(r.isError, `${question}: ${r.content[0]?.text}`).toBeFalsy();
      expect(r.structuredContent.rows.length, `${question} as A returned no rows`).toBeGreaterThan(0);
      expectNoneOf(`${question} as A`, json(r), B_MARKERS);
    }
    const aov = await callTool("answer_business_question", { question: "average_order_value" });
    expect(aov.structuredContent.rows[0]).toEqual(A_TOTALS);

    useToken(B.token);
    for (const question of QUESTION_NAMES) {
      const r = await callTool("answer_business_question", { question, limit: 20 });
      expectNoneOf(`${question} as B`, json(r), A_MARKERS);
    }
    const bAov = await callTool("answer_business_question", { question: "average_order_value" });
    expect(bAov.structuredContent.rows[0]).toEqual(B_TOTALS);
  }, 400_000); // step 16: 22 calls, each now also writing an audit row (one more Neon round trip)

  it("compare_designs, all three: A's side of every comparison is A's; B's is B's", async () => {
    const questions = ["units_per_product", "customer_copies", "revenue_total"];
    useToken(A.token);
    const a: Record<string, ToolResult> = {};
    for (const q of questions) {
      a[q] = await callTool("compare_designs", { question: q });
      expect(a[q]!.isError, a[q]!.content[0]?.text).toBeFalsy();
      expectNoneOf(`compare_designs ${q} as A`, json(a[q]!), B_MARKERS);
    }
    expect(a.revenue_total!.structuredContent.normalized.rows[0]).toEqual({ rows: 810, orders: 405, revenue: 116258.65 });
    expect(a.customer_copies!.structuredContent.normalized.rows).toHaveLength(13);
    expect(a.units_per_product!.structuredContent.normalized.rows).toContainEqual({ product: "Packing Tape (6 rolls)", units: 372 });

    // The flat side is the SHARED demo sheet (staging.flat_sales, no org_id),
    // the same for everyone by design, so only B's normalized side is checked.
    useToken(B.token);
    for (const q of questions) {
      const r = await callTool("compare_designs", { question: q });
      expectNoneOf(`compare_designs ${q} as B (normalized)`, JSON.stringify(r.structuredContent.normalized), A_MARKERS);
    }
    const bTotals = await callTool("compare_designs", { question: "revenue_total" });
    expect(bTotals.structuredContent.normalized.rows[0]).toEqual({ rows: 1, orders: 1, revenue: 9989001 });
  }, 120_000);

  it("list_orders: A pages its own orders; B sees its one order", async () => {
    useToken(A.token);
    const first = await callTool("list_orders", { limit: 50 });
    expect(first.structuredContent.orders).toHaveLength(50);
    expect(first.structuredContent.orders[0].order_date).toBe("2026-11-30");
    expectNoneOf("list_orders as A", json(first), B_MARKERS);
    const amna = await callTool("list_orders", { customer_id: 1, limit: 50 });
    expect(amna.structuredContent.orders).toHaveLength(41);
    expectNoneOf("list_orders customer 1 as A", json(amna), B_MARKERS);

    useToken(B.token);
    const b = await callTool("list_orders", { limit: 50 });
    expect(b.structuredContent.orders).toEqual([expect.objectContaining({ customer: PROBE.customer, total: 9989001 })]);
    expectNoneOf("list_orders as B", json(b), A_MARKERS);
  });

  it("get_sales_summary, every group_by: A's totals are A's; B's are B's", async () => {
    for (const group_by of GROUP_BY) {
      useToken(A.token);
      const a = await callTool("get_sales_summary", { group_by, limit: 24 });
      expect(a.isError, a.content[0]?.text).toBeFalsy();
      expect(a.structuredContent.totals, `get_sales_summary ${group_by} as A`).toEqual(A_TOTALS);
      expect(a.structuredContent.groups.length).toBeGreaterThan(0);
      expectNoneOf(`get_sales_summary ${group_by} as A`, json(a), B_MARKERS);

      useToken(B.token);
      const b = await callTool("get_sales_summary", { group_by, limit: 24 });
      expect(b.structuredContent.totals, `get_sales_summary ${group_by} as B`).toEqual(B_TOTALS);
      expectNoneOf(`get_sales_summary ${group_by} as B`, json(b), A_MARKERS);
    }
  }, 120_000);

  it("show_sales_dashboard, all twelve panels: A's panels hold only A's rows; B's only B's", async () => {
    // Wide enough for every order of both companies; two calls of six panels.
    const everything = { from: "2000-01-01", to: "2099-12-31", compare_to_previous: false };
    for (const [token, others, who] of [[A.token, B_MARKERS, "A"], [B.token, A_MARKERS, "B"]] as const) {
      useToken(token);
      for (const panels of [PANEL_NAMES.slice(0, 6), PANEL_NAMES.slice(6)]) {
        const r = await callTool("show_sales_dashboard", { ...everything, panels });
        expect(r.isError, `${who} ${panels.join(",")}`).toBeFalsy();
        expectNoneOf(`show_sales_dashboard ${panels.join(",")} as ${who}`, json(r), others);
      }
    }
    // And each company's own figures, the same as every other tool reports.
    for (const [token, totals] of [[A.token, A_TOTALS], [B.token, B_TOTALS]] as const) {
      useToken(token);
      const r = await callTool("show_sales_dashboard", { ...everything, panels: ["kpis"] });
      const items = (r.structuredContent.panels as { data: { items: { value: number }[] } }[])[0]!.data.items;
      expect(items.map((k) => k.value)).toEqual([totals.revenue, totals.orders, totals.average_order_value]);
    }
  });

  it("find_customers: A finds only its own customers; B only its one", async () => {
    useToken(A.token);
    const a = await callTool("find_customers", { search: "traders", limit: 10 });
    expect(a.isError).toBeFalsy();
    expect(a.structuredContent.customers.map((c: { name: string }) => c.name)).toContain("Amna Traders");
    expectNoneOf("find_customers as A", json(a), B_MARKERS);
    // A's search for B's customer by its exact name finds nothing.
    const probe = await callTool("find_customers", { search: PROBE.customer });
    expect(probe.structuredContent.customers).toEqual([]);

    useToken(B.token);
    const b = await callTool("find_customers", { search: PROBE.customer });
    expect(b.structuredContent.customers).toHaveLength(1);
    expect(b.structuredContent.customers[0].name).toBe(PROBE.customer);
    const bA = await callTool("find_customers", { search: "amna traders" });
    expect(bA.structuredContent.customers).toEqual([]);
    expectNoneOf("find_customers as B", json(bA), A_MARKERS);
  });

  it("create_order: A's order lands in A and B's in B, each numbered in its own company", async () => {
    useToken(A.token);
    const a = await callTool("create_order", { customer_id: 1, order_date: "2026-12-01", items: [{ product_id: 1, quantity: 1 }] });
    expect(a.isError, a.content[0]?.text).toBeFalsy();
    expect(a.structuredContent).toMatchObject({ order_id: 406, customer: "Amna Traders" });
    expectNoneOf("create_order as A", json(a), B_MARKERS);

    useToken(B.token);
    const b = await callTool("create_order", { customer_id: 1, order_date: "2026-12-01", items: [{ product_id: 1, quantity: 1 }] });
    expect(b.structuredContent).toMatchObject({ order_id: 2, customer: PROBE.customer });
    expectNoneOf("create_order as B", json(b), A_MARKERS);

    // And each company's count moved by exactly one.
    expect((await asTenant(A.orgId, "SELECT count(*)::int AS n FROM orders")).rows[0]).toEqual({ n: 406 });
    expect((await asTenant(B.orgId, "SELECT count(*)::int AS n FROM orders")).rows[0]).toEqual({ n: 2 });
  });
});

describe("data matrix guards: nothing new slips past the matrix", () => {
  it("lists every public table with an org_id column, and each has RLS enabled, forced and the tenant policy", async () => {
    const found = await withOwner(async (owner) => {
      const { rows } = await owner.query<{ table_name: string; rls: boolean; forced: boolean; policies: number }>(
        `SELECT c.table_name,
                cl.relrowsecurity AS rls, cl.relforcerowsecurity AS forced,
                (SELECT count(*)::int FROM pg_policies p
                  WHERE p.schemaname = 'public' AND p.tablename = c.table_name AND p.policyname = 'tenant_isolation'
                    AND p.cmd = 'ALL' AND p.roles = '{public}'
                    AND p.qual = p.with_check
                    AND p.qual = '(org_id = current_setting(''app.tenant_id''::text, true))') AS policies
         FROM information_schema.columns c
         JOIN pg_class cl ON cl.relname = c.table_name AND cl.relnamespace = 'public'::regnamespace
         WHERE c.table_schema = 'public' AND c.column_name = 'org_id'
         ORDER BY c.table_name`,
      );
      return rows;
    });
    expect(found.map((t) => t.table_name)).toEqual([...TABLES, ...OPERATIONAL_TABLES, ...POLICY_TABLES].sort());
    for (const t of found) expect(t, t.table_name).toMatchObject({ rls: true, forced: true, policies: 1 });
  });

  it("lists every tool the server offers", async () => {
    const { result } = await rpc("tools/list", {});
    const names = (result.tools as { name: string }[]).map((t) => t.name).sort();
    expect(names).toEqual([...NEON_TOOLS, ...NOT_NEON_TOOLS].sort());
  });
});
