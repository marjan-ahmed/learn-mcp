import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QUESTION_NAMES } from "../src/sales/questions";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteCompanies, PROBE, requireDatabase, seedFromDemo, seedProbe } from "./neon";

// The three sales tools against a real Postgres (the Neon dev branch), with
// three throwaway companies made for this run:
//   seeded = a copy of the demo data (the numbers below are the demo's)
//   probe  = one unmistakable 999 x 9,999.00 sale, which must never leak
//   empty  = no sales rows at all
// All their rows are deleted in afterAll, so the dev branch is left as it was.

let seeded: TestUser;
let probe: TestUser;
let empty: TestUser;

beforeAll(async () => {
  requireDatabase();
  seeded = await createTestUser("member");
  probe = await createTestUser("member");
  empty = await createTestUser("member");
  await deleteCompanies([seeded.orgId, probe.orgId, empty.orgId]); // in case a past run stopped early
  await seedFromDemo(seeded.orgId);
  await seedProbe(probe.orgId);
}, 60_000);

afterAll(async () => {
  await deleteCompanies([seeded.orgId, probe.orgId, empty.orgId]);
}, 60_000);

describe("describe_schema", () => {
  it("lists the five tables with org_id in every key, and counts only my company's rows", async () => {
    useToken(seeded.token);
    const r = await callTool("describe_schema", {});
    expect(r.isError).toBeFalsy();
    const tables = r.structuredContent.tables as { name: string; rowsInYourCompany: number; primaryKey: string; foreignKeys: string[] }[];
    expect(tables.map((t) => t.name)).toEqual(["customers", "categories", "products", "orders", "order_items"]);

    const rows = Object.fromEntries(tables.map((t) => [t.name, t.rowsInYourCompany]));
    expect(rows).toEqual({ customers: 13, categories: 4, products: 10, orders: 405, order_items: 810 });

    for (const t of tables) {
      expect(t.primaryKey, t.name).toMatch(/^PRIMARY KEY \(org_id, /);
      for (const fk of t.foreignKeys) expect(fk, t.name).toMatch(/^FOREIGN KEY \(org_id, /);
    }
    expect(r.structuredContent.note).toContain("org_id");
  });

  it("describes one table when asked", async () => {
    useToken(probe.token);
    const r = await callTool("describe_schema", { table: "orders" });
    expect(r.structuredContent.tables).toHaveLength(1);
    expect(r.structuredContent.tables[0]).toMatchObject({ name: "orders", rowsInYourCompany: 1 });
  });
});

describe("answer_business_question", () => {
  it("answers every one of the ten questions", async () => {
    useToken(seeded.token);
    for (const question of QUESTION_NAMES) {
      const r = await callTool("answer_business_question", { question });
      expect(r.isError, `${question}: ${r.content[0]?.text}`).toBeFalsy();
      expect(r.structuredContent.question).toBe(question);
      expect(r.structuredContent.rows.length, question).toBeGreaterThan(0);
      expect(r.structuredContent.rows.length, question).toBeLessThanOrEqual(20);
    }
    // Ten tool calls in a row, each with its own connection and (since prompt 6)
    // its own transaction and company setting: allow more than the default 30 s.
  }, 120_000);

  it("gets the demo numbers right", async () => {
    useToken(seeded.token);
    const aov = await callTool("answer_business_question", { question: "average_order_value" });
    expect(aov.structuredContent.rows[0]).toEqual({ orders: 405, revenue: 116258.65, average_order_value: 287.06 });

    const top = await callTool("answer_business_question", { question: "top_products", limit: 1 });
    expect(top.structuredContent.rows).toEqual([{ product: "Label Printer", category: "Electronics", units: 284, revenue: 36636 }]);

    // Dates come back as YYYY-MM-DD text, and the range filters them.
    const q1 = await callTool("answer_business_question", { question: "largest_orders", from: "2026-01-01", to: "2026-03-31", limit: 20 });
    for (const row of q1.structuredContent.rows) expect(row.order_date).toMatch(/^2026-0[1-3]-\d{2}$/);
    expect(q1.structuredContent.period).toEqual({ from: "2026-01-01", to: "2026-03-31" });
  });

  it("refuses a question that isn't one of the ten, a backwards range and a bad date", async () => {
    useToken(seeded.token);
    expect((await callTool("answer_business_question", { question: "drop_tables" })).isError).toBe(true);
    expect((await callTool("answer_business_question", { question: "top_products", from: "2026-05-01", to: "2026-01-01" })).isError).toBe(true);
    expect((await callTool("answer_business_question", { question: "top_products", from: "May 1st" })).isError).toBe(true);
    expect((await callTool("answer_business_question", { question: "top_products", limit: 500 })).isError).toBe(true);
  });

  it("refuses any SQL the model tries to pass", async () => {
    useToken(seeded.token);
    const r = await callTool("answer_business_question", {
      question: "top_customers",
      limit: 3,
      sql: "SELECT * FROM customers WHERE org_id <> ''",
    });
    // Step 16: the schema is strict, so the extra field is refused, not dropped.
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).not.toContain(PROBE.customer);
    // Without it, the fixed question runs, for this company only.
    const ok = await callTool("answer_business_question", { question: "top_customers", limit: 3 });
    expect(ok.structuredContent.rows.map((x: { customer: string }) => x.customer)).not.toContain(PROBE.customer);
    expect(ok.structuredContent.rows).toHaveLength(3);
  });

  it("answers with no rows, and a seeding hint, for a company with no sales", async () => {
    useToken(empty.token);
    const r = await callTool("answer_business_question", { question: "top_products" });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent.rows).toEqual([]);
    expect(r.content[0]!.text).toContain("db:seed");
  });
});

describe("compare_designs", () => {
  it("shows the list cells the flat sheet hides products in", async () => {
    useToken(seeded.token);
    const r = await callTool("compare_designs", { question: "units_per_product" });
    expect(r.isError).toBeFalsy();
    const tape = (r.structuredContent.normalized.rows as { product: string; units: number }[]).find((x) => x.product === "Packing Tape (6 rolls)");
    expect(tape?.units).toBe(372);
    expect(r.structuredContent.differences.join("\n")).toContain("Packing Tape (6 rolls)");
    expect(r.structuredContent.anomalies.join("\n")).toContain("1NF");
  });

  it("names the customer the sheet gives two cities, and keeps one in the tables", async () => {
    useToken(seeded.token);
    const copies = await callTool("compare_designs", { question: "customer_copies" });
    // 805 rows from 0001 plus the conflicting row from 0005.
    expect(copies.structuredContent.differences[0]).toContain("806 times");
    const anomalies = copies.structuredContent.anomalies.join("\n");
    expect(anomalies).toContain("Two cities for one customer");
    expect(anomalies).toContain("Amna Traders");
    expect(anomalies).toMatch(/Lahore on \d+ rows, Islamabad on 1 row \(order 406\)/);
    expect(anomalies).toContain("Your customers table keeps one city for them (Lahore)");
    expect(anomalies).toContain("Update anomaly");
  });

  it("explains the sheet's extra 6.20: one line never loaded into the tables", async () => {
    useToken(seeded.token);
    const totals = await callTool("compare_designs", { question: "revenue_total" });
    expect(totals.structuredContent.flat.rows[0]).toMatchObject({ rows: 806, orders: 406, revenue: 116264.85 });
    expect(totals.structuredContent.normalized.rows[0]).toMatchObject({ rows: 810, orders: 405, revenue: 116258.65 });
    expect(totals.structuredContent.differences.join("\n")).toContain("a difference of 6.2. The sheet has 1 line (order 406)");
  });

  it("tells a company with no sales to seed first", async () => {
    useToken(empty.token);
    const r = await callTool("compare_designs", { question: "revenue_total" });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain(`npm run db:seed -- ${empty.orgId}`);
  });
});

describe("tenant isolation: another company's rows never appear", () => {
  it("never shows the probe company's sale to the seeded company, in any tool", async () => {
    useToken(seeded.token);
    const answers = [
      await callTool("describe_schema", {}),
      await callTool("compare_designs", { question: "units_per_product" }),
      await callTool("compare_designs", { question: "customer_copies" }),
      await callTool("compare_designs", { question: "revenue_total" }),
    ];
    for (const question of QUESTION_NAMES) answers.push(await callTool("answer_business_question", { question, limit: 20 }));

    for (const r of answers) {
      const all = JSON.stringify(r);
      for (const marker of [PROBE.customer, PROBE.city, PROBE.product, PROBE.category, "9989001"]) expect(all).not.toContain(marker);
    }
    // The totals are exactly the demo's: 999 x 9,999 was not added in.
    const aov = await callTool("answer_business_question", { question: "average_order_value" });
    expect(aov.structuredContent.rows[0].revenue).toBe(116258.65);
    // 15 tool calls in a row, each with its own Neon connection: allow more than the default 30 s.
  }, 300_000); // step 16: every call now also writes an audit row (one more Neon round trip)

  it("shows the probe company only its own sale", async () => {
    useToken(probe.token);
    const top = await callTool("answer_business_question", { question: "top_products", limit: 20 });
    expect(top.structuredContent.rows).toEqual([{ product: PROBE.product, category: PROBE.category, units: 999, revenue: 9989001 }]);

    const customers = await callTool("answer_business_question", { question: "top_customers", limit: 20 });
    expect(customers.structuredContent.rows.map((x: { customer: string }) => x.customer)).toEqual([PROBE.customer]);
  });
});
