import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { withClient } from "../src/db/client";
import { forTenant } from "../src/db/tenant";
import { saveOrder } from "../src/sales/create-order";
import { safeDbErrorFields, salesDbUnavailable } from "../src/tools/errors";
import { createTestUser, type TestUser } from "./auth";
import { callTool, rpc, useToken } from "./mcp";
import { BUSINESS_TABLES, deleteCompanies, requireDatabase, seedFromDemo, seedProbe, withOwner } from "./neon";

// The gaps row-level security leaves open (book lesson 19.10), one test each:
//   a. "not found" must read the same for a missing row and another company's row
//   b. no SECURITY DEFINER function, owner-rights view or materialized view the
//      connector role can reach (each would read past the policies)
//   c. no TRUNCATE for either role (RLS doesn't apply to TRUNCATE)
//   d. no rows in logs or error messages
//
//   A = a copy of the demo data; B = the probe company (customer 1, product 1 only)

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

describe("19.10 a: another company's row is answered exactly like a missing one", () => {
  // Every tool input that names a row. A guard below fails if a tool gains an
  // *_id input that isn't listed here.
  const ID_INPUTS = [
    "add_to_draft.customer_id",
    "add_to_draft.items[].product_id",
    "approve_report.run_id",
    "create_order.customer_id",
    "create_order.items[].product_id",
    // Step 12: an import, named by its uuid. Tested below.
    "get_import_status.import_id",
    // Step 13: a report run, named by its uuid. Tested in test/sales-report-tools.test.ts.
    "get_report_status.run_id",
    "list_orders.customer_id",
    "list_orders.product_id",
  ];

  // Customer 5 and product 5 exist in A, not in B; 999 exists nowhere.
  // The id itself is echoed back, so it is replaced by N before comparing.
  const same = (a: string, b: string, idA: string, idB: string) => expect(a.replaceAll(idA, "N")).toBe(b.replaceAll(idB, "N"));

  it("create_order: customer_id and product_id", async () => {
    useToken(B.token);
    const theirCustomer = await callTool("create_order", { customer_id: 5, items: [{ product_id: 1, quantity: 1 }] });
    const noCustomer = await callTool("create_order", { customer_id: 999, items: [{ product_id: 1, quantity: 1 }] });
    expect(theirCustomer.isError).toBe(true);
    same(theirCustomer.content[0]!.text, noCustomer.content[0]!.text, "5", "999");

    const theirProduct = await callTool("create_order", { customer_id: 1, items: [{ product_id: 5, quantity: 1 }] });
    const noProduct = await callTool("create_order", { customer_id: 1, items: [{ product_id: 999, quantity: 1 }] });
    expect(theirProduct.isError).toBe(true);
    same(theirProduct.content[0]!.text, noProduct.content[0]!.text, "5", "999");
  });

  it("add_to_draft: customer_id and product_id", async () => {
    useToken(B.token);
    const theirCustomer = await callTool("add_to_draft", { customer_id: 5 });
    const noCustomer = await callTool("add_to_draft", { customer_id: 999 });
    expect(theirCustomer.isError).toBe(true);
    same(theirCustomer.content[0]!.text, noCustomer.content[0]!.text, "5", "999");

    const theirProduct = await callTool("add_to_draft", { items: [{ product_id: 5, quantity: 1 }] });
    const noProduct = await callTool("add_to_draft", { items: [{ product_id: 999, quantity: 1 }] });
    expect(theirProduct.isError).toBe(true);
    same(theirProduct.content[0]!.text, noProduct.content[0]!.text, "5", "999");
  });

  it("list_orders: customer_id and product_id filters", async () => {
    useToken(B.token);
    for (const field of ["customer_id", "product_id"]) {
      const theirs = await callTool("list_orders", { [field]: 5 });
      const nobody = await callTool("list_orders", { [field]: 999 });
      expect(theirs.isError, field).toBeFalsy();
      expect(theirs.structuredContent.orders, field).toEqual([]);
      same(theirs.content[0]!.text, nobody.content[0]!.text, "5", "999");
      expect({ ...theirs.structuredContent, filters: null }).toEqual({ ...nobody.structuredContent, filters: null });
    }
  });

  it("get_import_status: another company's import, and a colleague's, read exactly like a made-up one", async () => {
    // An import of A's, started by A, with a failed row whose reason only A may see.
    const importId = crypto.randomUUID();
    const SECRET_REASON = "Customer 5 isn't a customer of this company. (A-only import marker)";
    await forTenant(A, async (c) => {
      await c.query(
        `INSERT INTO imports (org_id, import_id, started_by, request_id, status, total_rows, total_orders, total_batches)
         VALUES ($1, $2, $3, 'rls-gaps', 'running', 2, 1, 1)`,
        [A.orgId, importId, A.userId],
      );
      await c.query("INSERT INTO import_rows (org_id, import_id, row_no, ok, order_id, reason) VALUES ($1, $2, 2, false, NULL, $3)", [
        A.orgId,
        importId,
        SECRET_REASON,
      ]);
    });

    // A sees its own import, so the checks below can't pass because nothing is there.
    useToken(A.token);
    const own = await callTool("get_import_status", { import_id: importId });
    expect(own.isError).toBeFalsy();
    expect(own.structuredContent).toMatchObject({ status: "running", rows_failed: 1, rows_waiting: 1 });
    expect(JSON.stringify(own)).toContain(SECRET_REASON);

    const madeUp = crypto.randomUUID();
    // Another company (B), and another user in A's OWN company: both get the
    // same answer as an import_id that doesn't exist, and none of A's rows.
    const colleague = await createTestUser("member", A.orgId);
    for (const [who, token] of [
      ["B", B.token],
      ["A's colleague", colleague.token],
    ] as const) {
      useToken(token);
      const theirs = await callTool("get_import_status", { import_id: importId });
      const nobody = await callTool("get_import_status", { import_id: madeUp });
      expect(theirs.isError, who).toBe(true);
      expect(theirs.structuredContent, who).toBeUndefined();
      same(theirs.content[0]!.text, nobody.content[0]!.text, importId, madeUp);
      expect(JSON.stringify(theirs), who).not.toContain(SECRET_REASON);
      expect(JSON.stringify(theirs), who).not.toContain(A.orgId);
    }
  });

  it("list_orders: a cursor made for company A only ever pages company B's own orders", async () => {
    useToken(A.token);
    const aPage = await callTool("list_orders", { limit: 5 });
    useToken(B.token);
    const r = await callTool("list_orders", { limit: 5, cursor: aPage.structuredContent.nextCursor });
    // The cursor holds a position, never a company, so B gets B's rows after it.
    expect(r.isError).toBeFalsy();
    for (const o of r.structuredContent.orders) expect(o.customer).toBe("Probe Imports Ltd");
    expect(JSON.stringify(r)).not.toContain("Amna Traders");
  });

  it("no other tool input names a row (guard)", async () => {
    const { result } = await rpc("tools/list", {});
    const found: string[] = [];
    for (const t of result.tools as { name: string; inputSchema: { properties?: Record<string, { items?: { properties?: object } }> } }[]) {
      for (const [k, v] of Object.entries(t.inputSchema.properties ?? {})) {
        if (/_id$/.test(k)) found.push(`${t.name}.${k}`);
        for (const sub of Object.keys(v.items?.properties ?? {})) if (/_id$/.test(sub)) found.push(`${t.name}.${k}[].${sub}`);
      }
    }
    expect(found.sort()).toEqual([...ID_INPUTS].sort());
  });
});

describe("19.10 b: nothing the connector role can reach runs with the owner's rights", () => {
  // Excluded on purpose:
  //   - pg_catalog and information_schema: PostgreSQL's own functions and
  //     views. They show catalog metadata, not business rows, and are not ours.
  //   - objects in a schema stockroom_app has no USAGE on: it can't reach them
  //     at all, whatever their own privileges say (this is where Neon keeps
  //     its own helpers).
  // Everything else counts, extension-owned functions included.
  const SYSTEM = "n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp\\_%'";

  // Step 20 allows exactly two, each returning one company ID for one exact
  // Stripe ID, because a webhook has no signed-in user (db/neon/0021). A third
  // one fails here until someone reviews it.
  const LOOKUPS = ["public.company_for_checkout_session", "public.company_for_subscription"];

  it("no SECURITY DEFINER function it can EXECUTE, except the two Stripe lookups", async () => {
    const rows = await withOwner(async (o) =>
      (await o.query(`SELECT n.nspname || '.' || p.proname AS fn
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE p.prosecdef AND ${SYSTEM}
           AND has_schema_privilege('stockroom_app', n.oid, 'USAGE')
           AND has_function_privilege('stockroom_app', p.oid, 'EXECUTE') ORDER BY 1`)).rows,
    );
    expect(rows).toEqual(LOOKUPS.map((fn) => ({ fn })));
  });

  it("no view it can SELECT unless the view is security_invoker", async () => {
    const rows = await withOwner(async (o) =>
      (await o.query(`SELECT n.nspname || '.' || c.relname AS view
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind = 'v' AND ${SYSTEM}
           AND has_schema_privilege('stockroom_app', n.oid, 'USAGE')
           AND has_table_privilege('stockroom_app', c.oid, 'SELECT')
           AND NOT coalesce('security_invoker=true' = ANY(c.reloptions) OR 'security_invoker=on' = ANY(c.reloptions), false)`)).rows,
    );
    expect(rows).toEqual([]);
  });

  it("no materialized view it can SELECT (a stored copy has no policies at all)", async () => {
    const rows = await withOwner(async (o) =>
      (await o.query(`SELECT n.nspname || '.' || c.relname AS matview
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind = 'm' AND ${SYSTEM}
           AND has_schema_privilege('stockroom_app', n.oid, 'USAGE')
           AND has_table_privilege('stockroom_app', c.oid, 'SELECT')`)).rows,
    );
    expect(rows).toEqual([]);
  });

  it("new functions are not executable by PUBLIC by default (0007's default privileges)", async () => {
    const rows = await withOwner(async (o) =>
      (await o.query(`SELECT defaclacl::text AS acl FROM pg_default_acl
         WHERE defaclrole = (SELECT oid FROM pg_roles WHERE rolname = current_user)
           AND defaclobjtype = 'f' AND defaclnamespace = 0`)).rows,
    );
    // An entry exists, and it grants nothing to PUBLIC ("=X/..." would).
    expect(rows).toHaveLength(1);
    expect(rows[0]!.acl).not.toMatch(/[{,]=X/);
  });
});

describe("19.10 c: TRUNCATE (which RLS doesn't see) is refused to both roles", () => {
  // Each attempt runs inside BEGIN ... ROLLBACK, so even if the privilege were
  // wrongly there, the TRUNCATE would never take effect.
  async function truncateCode(run: <T>(fn: (c: import("pg").Client) => Promise<T>) => Promise<T>, table: string): Promise<string | undefined> {
    return run(async (c) => {
      await c.query("BEGIN");
      try {
        await c.query(`TRUNCATE ${table}`);
        return undefined;
      } catch (err) {
        return (err as { code?: string }).code;
      } finally {
        await c.query("ROLLBACK").catch(() => {});
      }
    });
  }

  for (const table of BUSINESS_TABLES) {
    it(`${table}: connector role and owner both get 42501`, async () => {
      expect(await truncateCode(withClient, table), "stockroom_app").toBe("42501");
      expect(await truncateCode(withOwner, table), "the owner").toBe("42501");
    });
  }
});

describe("19.10 d: no rows in logs or error messages", () => {
  afterEach(() => vi.restoreAllMocks());

  // Captures everything the Worker writes to its logs during fn.
  async function captureLogs(fn: () => Promise<unknown>): Promise<string> {
    const lines: string[] = [];
    const keep = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    vi.spyOn(console, "error").mockImplementation(keep);
    vi.spyOn(console, "log").mockImplementation(keep);
    vi.spyOn(console, "warn").mockImplementation(keep);
    await fn();
    return lines.join("\n");
  }

  // What to check in everything written to the logs and sent to the model.
  function expectClean(out: string, secrets: string[]) {
    for (const secret of secrets) expect(out).not.toContain(secret);
    expect(out).not.toMatch(/Failing row|Key \(|INSERT|SELECT/);
  }

  // Finding while writing this test: with row-level security on, PostgreSQL
  // itself leaves the row out of the error for a role that is subject to the
  // policies (no "Failing row contains (...)", no "Key (...)=(...)"), so the
  // error can't leak another company's values. The owner has BYPASSRLS, so
  // its errors still carry the row. Both are checked: the connector role's
  // errors have no detail at all, and even an error WITH the row in it is
  // logged and answered without it.

  it("a CHECK violation on create_order's path: no row in the error, the logs or the answer", async () => {
    // saveOrder inside forTenant, the exact path create_order runs, past the
    // tool's own input checks: line 2 has quantity 0, which order_items'
    // CHECK refuses after the order row was written.
    const err = await forTenant(A, (c) =>
      saveOrder(c, A.orgId, { customerId: 1, orderDate: "2026-12-01", items: [{ productId: 1, quantity: 7 }, { productId: 2, quantity: 0 }] }),
    ).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("23514");
    expect((err as { detail?: string }).detail, "PostgreSQL hides the row under RLS").toBeFalsy();

    let result: ReturnType<typeof salesDbUnavailable> | undefined;
    const logs = await captureLogs(async () => {
      result = salesDbUnavailable("create_order", err);
    });
    expectClean(logs, [A.orgId]);
    expectClean(JSON.stringify(result), [A.orgId, "order_items_quantity_check"]);
    expect(logs).toContain('"sqlstate":"23514"'); // still useful to us: which rule failed
    expect(JSON.stringify(result)).toContain("Nothing was changed");
  });

  it("errors that DO carry the row (raised as the owner): logged as code, table and constraint only", async () => {
    // As the owner (BYPASSRLS), inside a transaction that is rolled back.
    const raise = (sql: string, params: unknown[]) =>
      withOwner(async (o) => {
        await o.query("BEGIN");
        try {
          await o.query("SELECT set_config('app.tenant_id', $1, true)", [A.orgId]);
          await o.query(sql, params);
          return undefined;
        } catch (e) {
          return e;
        } finally {
          await o.query("ROLLBACK").catch(() => {});
        }
      });

    const duplicate = await raise(
      "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Dup Secret Name', 'dup@secret.example', 'Secret City')",
      [A.orgId],
    );
    const check = await raise(
      "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1, 9, 0, 4242.42)",
      [A.orgId],
    );
    // These errors really carry row data, so the test means something.
    expect((duplicate as { detail?: string }).detail).toContain(A.orgId);
    expect((check as { detail?: string }).detail).toContain("4242.42");

    for (const [err, code, table] of [[duplicate, "23505", "customers"], [check, "23514", "order_items"]] as const) {
      let result: ReturnType<typeof salesDbUnavailable> | undefined;
      const logs = await captureLogs(async () => {
        result = salesDbUnavailable("create_order", err);
      });
      for (const out of [logs, JSON.stringify(result)]) expectClean(out, [A.orgId, "Dup Secret Name", "dup@secret.example", "Secret City", "4242.42"]);
      expect(logs).toContain(`"sqlstate":"${code}"`);
      expect(logs).toContain(`"table":"${table}"`);
    }
  });

  it("safeDbErrorFields keeps a driver error's message but never a database error's message, detail or where", () => {
    const dbError = Object.assign(new Error('invalid input syntax for type integer: "4111 1111 1111 1111"'), {
      code: "22P02",
      detail: "Failing row contains (secret)",
      where: "SQL statement \"INSERT ...\"",
    });
    expect(safeDbErrorFields(dbError)).toEqual({ sqlstate: "22P02" });
    expect(safeDbErrorFields(new Error("Connection terminated unexpectedly"))).toEqual({ message: "Connection terminated unexpectedly" });
  });
});
