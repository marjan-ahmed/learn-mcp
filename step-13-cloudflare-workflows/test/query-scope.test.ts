/// <reference types="vite/client" />
// vite/client types: import.meta.glob, used by query check 2 below.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ORDER_SQL } from "../src/sales/create-order";
import { LIST_ORDERS_SQL } from "../src/sales/orders";
import { QUESTIONS } from "../src/sales/questions";
import { SUMMARY_SQL, TOTALS_SQL } from "../src/sales/summary";
import { COMPARE_SQL } from "../src/tools/compare-designs";
import { COUNTS_SQL } from "../src/tools/describe-schema";
import { createTestUser, type TestUser } from "./auth";
import { deleteCompanies, requireDatabase, seedFromDemo, seedProbe, withOwner } from "./neon";

// The FIRST wall, checked on its own: does every query name the company
// itself (org_id = $1), or does it only stay inside the company because
// row-level security hides the rest?
//
// The data matrix can't tell those apart. A query that forgot its org_id
// filter returns exactly the right rows while RLS is on, so it passes; it
// leaks the day a policy is dropped, a table is added without one, or the
// query runs as a role that bypasses RLS. Two checks catch it:
//
//   1. Run the queries with RLS OUT of the way: as the owner, who has
//      BYPASSRLS (dev branch only), for company B while company A's rows are
//      in the same tables. Any A row that comes back means the SQL itself
//      doesn't scope to the company.
//   2. Read the source: every SQL string in src/ that touches a business
//      table must tie each table to the company ($1, or the `p` row that
//      holds $1). This one needs no database and also covers queries nobody
//      remembered to list in check 1.

const BUSINESS = ["customers", "categories", "products", "orders", "order_items"];

// ---------------------------------------------------------------------------
// 1. The queries, run where row-level security can't help them.
// ---------------------------------------------------------------------------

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

// Every SQL constant the tools run, by name. Writes are left out of the run
// (row-level security's WITH CHECK and check 2 cover them); so are queries
// that read only staging.flat_sales, the shared demo sheet with no org_id.
// The guard test makes sure nothing is silently missing from either list.
type Check = { sql: string; params: (b: string) => unknown[] };
const RANGE = (lim: number) => (b: string) => [b, null, null, lim];
const READS: Record<string, Check> = {
  ...Object.fromEntries(Object.entries(QUESTIONS).map(([k, q]) => [`QUESTIONS.${k}`, { sql: q.sql, params: RANGE(20) }])),
  ...Object.fromEntries(Object.entries(SUMMARY_SQL).map(([k, sql]) => [`SUMMARY_SQL.${k}`, { sql, params: RANGE(24) }])),
  TOTALS_SQL: { sql: TOTALS_SQL, params: RANGE(24) },
  LIST_ORDERS_SQL: { sql: LIST_ORDERS_SQL, params: (b) => [b, null, null, null, null, null, null, 51] },
  COUNTS_SQL: { sql: COUNTS_SQL, params: (b) => [b] },
  "COMPARE_SQL.orderCount": { sql: COMPARE_SQL.orderCount, params: (b) => [b] },
  "COMPARE_SQL.normUnits": { sql: COMPARE_SQL.normUnits, params: (b) => [b] },
  "COMPARE_SQL.normCustomers": { sql: COMPARE_SQL.normCustomers, params: (b) => [b] },
  "COMPARE_SQL.normTotals": { sql: COMPARE_SQL.normTotals, params: (b) => [b] },
  "COMPARE_SQL.missingLines": { sql: COMPARE_SQL.missingLines, params: (b) => [b] },
  // Customer 5 and product 5 exist in A only.
  "ORDER_SQL.customer": { sql: ORDER_SQL.customer, params: (b) => [b, 5] },
  "ORDER_SQL.products": { sql: ORDER_SQL.products, params: (b) => [b, [1, 2, 3, 4, 5]] },
  "ORDER_SQL.nextId": { sql: ORDER_SQL.nextId, params: (b) => [b] },
  "ORDER_SQL.byDraft": { sql: ORDER_SQL.byDraft, params: (b) => [b, "00000000-0000-4000-8000-000000000000"] },
  // Order 5 exists in A only; products 2 to 5 too.
  "ORDER_SQL.savedLines": { sql: ORDER_SQL.savedLines, params: (b) => [b, 5] },
  "ORDER_SQL.catalog": { sql: ORDER_SQL.catalog, params: (b) => [b, [2, 3, 4, 5]] },
  // Step 12: an order an import already created. No import in either company.
  "ORDER_SQL.byImport": { sql: ORDER_SQL.byImport, params: (b) => [b, "00000000-0000-4000-8000-000000000000", "A-1"] },
};
const NOT_RUN = [
  "COMPARE_SQL.flatUnits", "COMPARE_SQL.flatCopies", "COMPARE_SQL.cityConflicts", "COMPARE_SQL.flatTotals", // shared sheet only
  "ORDER_SQL.lock", "ORDER_SQL.insertOrder", "ORDER_SQL.insertImportedOrder", "ORDER_SQL.insertLines", // a lock and writes
];

// What B's own answer must be, where a leak would change a number rather
// than add a name.
const B_EXPECTED: Record<string, unknown> = {
  COUNTS_SQL: [1, 1, 1, 1, 1].map((rows, i) => ({ table_name: BUSINESS[i], rows })),
  "COMPARE_SQL.orderCount": [{ orders: 1 }],
  "COMPARE_SQL.normTotals": [{ rows: 1, orders: 1, revenue: 9989001 }],
  "ORDER_SQL.customer": [],
  "ORDER_SQL.products": [{ product_id: 1 }],
  "ORDER_SQL.nextId": [{ order_id: 2 }],
  "ORDER_SQL.byDraft": [],
  "ORDER_SQL.byImport": [],
  "ORDER_SQL.savedLines": [],
  "ORDER_SQL.catalog": [],
};

describe("query check 1: each query scopes itself, with row-level security bypassed", () => {
  it("lists every SQL constant (guard)", () => {
    const all = [
      ...Object.keys(QUESTIONS).map((k) => `QUESTIONS.${k}`),
      ...Object.keys(SUMMARY_SQL).map((k) => `SUMMARY_SQL.${k}`),
      "TOTALS_SQL", "LIST_ORDERS_SQL", "COUNTS_SQL",
      ...Object.keys(COMPARE_SQL).map((k) => `COMPARE_SQL.${k}`),
      ...Object.keys(ORDER_SQL).map((k) => `ORDER_SQL.${k}`),
    ];
    expect([...Object.keys(READS), ...NOT_RUN].sort()).toEqual(all.sort());
  });

  it("returns none of company A's rows when run for company B", async (ctx) => {
    const bypass = await withOwner(async (o) => (await o.query<{ b: boolean }>("SELECT rolbypassrls AS b FROM pg_roles WHERE rolname = current_user")).rows[0]!.b);
    if (!bypass) {
      // Without BYPASSRLS the policies would hide A's rows and this check
      // would pass for the wrong reason. Check 2 below still runs.
      ctx.skip("The owner in .env.migrations has no BYPASSRLS, so this check can't see past row-level security.");
    }

    // Names and the totals that only exist in A's (demo) data.
    const { customers, products } = await withOwner(async (o) => {
      await o.query("BEGIN");
      await o.query("SELECT set_config('app.tenant_id', $1, true)", [A.orgId]);
      const c = (await o.query<{ name: string }>("SELECT name FROM customers WHERE org_id = $1", [A.orgId])).rows.map((r) => r.name);
      const p = (await o.query<{ name: string }>("SELECT name FROM products WHERE org_id = $1", [A.orgId])).rows.map((r) => r.name);
      await o.query("ROLLBACK");
      return { customers: c, products: p };
    });
    const A_MARKERS = [...customers, ...products, "116258.65"];
    expect(customers.length).toBeGreaterThan(0);

    const leaks: string[] = [];
    await withOwner(async (o) => {
      for (const [name, check] of Object.entries(READS)) {
        // B is set as the company too, so the ONLY thing missing compared with
        // the Worker is row-level security.
        await o.query("BEGIN");
        await o.query("SELECT set_config('app.tenant_id', $1, true)", [B.orgId]);
        const rows = (await o.query(check.sql, check.params(B.orgId))).rows;
        await o.query("ROLLBACK");

        const text = JSON.stringify(rows);
        for (const m of A_MARKERS) if (text.includes(m)) leaks.push(`${name} returned A's "${m}"`);
        if (name in B_EXPECTED && text !== JSON.stringify(B_EXPECTED[name])) leaks.push(`${name} returned ${text.slice(0, 120)}`);
        if (name === "COMPARE_SQL.missingLines" && (rows[0] as { lines: number }).lines < 700) leaks.push(`${name} counted other companies' orders as B's`);
      }
    });
    expect(leaks).toEqual([]);
  }, 120_000);
});

// ---------------------------------------------------------------------------
// 2. The source: every business table in every SQL string tied to $1.
// ---------------------------------------------------------------------------

// Every .ts file under src/, as text (Vite's raw import: no file system needed
// inside the Workers runtime).
const SOURCES = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

// The string and template literals of a file that look like SQL touching a
// business table. Comments are removed first, so prose in backticks isn't read
// as code. SQL keywords are matched in capitals, the way this code writes SQL.
export function sqlStrings(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
  const literals = [...code.matchAll(/`(?:[^`\\]|\\.)*`|"(?:[^"\\\n]|\\.)*"/g)].map((m) => m[0].slice(1, -1));
  const touches = new RegExp(`\\b(FROM|JOIN|INTO|UPDATE)\\s+(${BUSINESS.join("|")})\\b`);
  return literals.filter((s) => /\b(SELECT|INSERT INTO|UPDATE|DELETE FROM)\b/.test(s) && touches.test(s));
}

const NOT_ALIAS = new Set(["ON", "WHERE", "JOIN", "LEFT", "RIGHT", "INNER", "CROSS", "FULL", "GROUP", "ORDER", "LIMIT", "USING", "SET", "RETURNING", "VALUES", "SELECT", "UNION", "HAVING", "AND", "OR", "NATURAL", "WINDOW"]);
// The rows that hold the company: $1 itself, the `p` parameter row every
// statement builds from $1 (questions.ts PARAMS, orders.ts), and the
// `period` row inactive_customers builds from p.
const ANCHORS = new Set(["$1", "p", "period"]);

// Returns each business-table reference in one SQL string that is NOT tied to
// the company. A reference with an alias ("orders o") is tied if a chain of
// org_id equalities links o.org_id to $1 (o.org_id = p.org_id, or
// c.org_id = o.org_id where o is tied). A reference without an alias must have
// its own "org_id = $1" (or = p.org_id) before the next table reference.
// An INSERT is tied if its column list starts with org_id and it uses $1.
export function unscopedTables(sql: string): string[] {
  const refRe = new RegExp(`\\b(FROM|JOIN|INTO|UPDATE)\\s+(${BUSINESS.join("|")})\\b(?:\\s+(?:AS\\s+)?([A-Za-z_][A-Za-z0-9_]*))?`, "g");
  const refs = [...sql.matchAll(refRe)].map((m) => {
    const alias = m[3] && !NOT_ALIAS.has(m[3].toUpperCase()) ? m[3] : undefined;
    return { kw: m[1]!, table: m[2]!, alias, index: m.index!, end: m.index! + m[0].length };
  });

  // Union-find over names: aliases, "p", "period", "$1".
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    if (!parent.has(x)) parent.set(x, x);
    const p = parent.get(x)!;
    if (p === x) return x;
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  const union = (a: string, b: string) => parent.set(find(a), find(b));
  for (const m of sql.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\.org_id\s*=\s*(?:([A-Za-z_][A-Za-z0-9_]*)\.org_id\b|(\$1)\b)/g)) {
    union(m[1]!, m[2] ?? m[3]!);
  }
  const anchored = (name: string) => [...ANCHORS].some((a) => find(a) === find(name));

  const problems: string[] = [];
  refs.forEach((ref, i) => {
    if (ref.kw === "INTO") {
      if (!(/^\s*\(\s*org_id\b/.test(sql.slice(ref.end)) && /\$1\b/.test(sql))) problems.push(`INSERT INTO ${ref.table}`);
      return;
    }
    if (ref.alias) {
      if (!anchored(ref.alias)) problems.push(`${ref.table} ${ref.alias}`);
      return;
    }
    const segment = sql.slice(ref.end, refs[i + 1]?.index ?? sql.length);
    if (!/(^|[^.\w])org_id\s*=\s*(\$1\b|p\.org_id\b|period\.org_id\b|ANY\(\$1)/.test(segment)) problems.push(ref.table);
  });
  return problems;
}

describe("query check 2: the source of every query names the company", () => {
  it("the scanner itself: tells a scoped query from an unscoped one", () => {
    expect(unscopedTables("SELECT * FROM orders WHERE org_id = $1")).toEqual([]);
    expect(unscopedTables("SELECT * FROM orders WHERE order_id = $2")).toEqual(["orders"]);
    expect(unscopedTables("FROM p JOIN orders o ON o.org_id = p.org_id JOIN customers c ON c.org_id = o.org_id")).toEqual([]);
    // The chain must reach $1: two tables tied only to each other are not scoped.
    expect(unscopedTables("FROM p JOIN orders o ON TRUE JOIN customers c ON c.org_id = o.org_id")).toEqual(["orders o", "customers c"]);
    expect(unscopedTables("INSERT INTO orders (org_id, order_id) VALUES ($1, $2)")).toEqual([]);
    expect(unscopedTables("INSERT INTO orders (order_id) VALUES ($2)")).toEqual(["INSERT INTO orders"]);
  });

  it("finds the SQL in src/ (so an empty scan can't pass by accident)", () => {
    const files = Object.keys(SOURCES);
    expect(files.length).toBeGreaterThan(10);
    const count = Object.values(SOURCES).reduce((n, s) => n + sqlStrings(s).length, 0);
    expect(count).toBeGreaterThan(20);
  });

  it("every business table in every SQL string in src/ is tied to the company", () => {
    const problems: string[] = [];
    for (const [file, source] of Object.entries(SOURCES)) {
      for (const sql of sqlStrings(source)) {
        for (const p of unscopedTables(sql)) problems.push(`${file.replace("../", "")}: ${p} in "${sql.replace(/\s+/g, " ").trim().slice(0, 90)}..."`);
      }
    }
    expect(problems).toEqual([]);
  });
});

describe("query check 2b: only forTenant opens a connection to the business tables", () => {
  // withClient (src/db/client.ts) opens a connection with NO company set.
  // Under row-level security its queries see nothing, so a tool that used it
  // would quietly answer "no data". Only src/db/tenant.ts may import it.
  it("no file in src/ but src/db/tenant.ts imports withClient", () => {
    const offenders = Object.entries(SOURCES)
      .filter(([file, source]) => !file.endsWith("/db/tenant.ts") && !file.endsWith("/db/client.ts") && /\bwithClient\b/.test(source))
      .map(([file]) => file.replace("../", ""));
    expect(offenders).toEqual([]);
  });
});

describe("query check 2c: no tool knows which database it is using", () => {
  // The tenant router (src/db/tenant.ts) turns a company's tier and binding
  // into a database. A tool must call forTenant(getTenant(), ...) and stay
  // ignorant of both: the day a tool tests the tier or names a binding, the
  // enterprise path starts to depend on code that was written for the shared
  // one, and a new tier becomes a change in every tool instead of one module.
  it("no file under src/tools/ or src/server.ts mentions a tier or a binding", () => {
    const pattern = /\b(tier|HYPERDRIVE|databaseBinding|enterprise)\b/i;
    const offenders = Object.entries(SOURCES)
      .filter(([file]) => file.includes("/tools/") || file.endsWith("/server.ts"))
      .filter(([, source]) => pattern.test(source))
      .map(([file]) => file.replace("../", ""));
    expect(offenders).toEqual([]);
  });
});
