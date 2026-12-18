import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteCompanies, PROBE, requireDatabase, seedFromDemo, seedProbe } from "./neon";

// find_customers and find_products' name match (step 19). Both exist because
// of the ChatGPT eval: with no lookup by name, the model found ids with
// list_orders and get_sales_summary, opening a table and a chart nobody asked
// for. Two throwaway companies: seeded (the demo data) and probe (one sale).

let seeded: TestUser;
let probe: TestUser;

beforeAll(async () => {
  requireDatabase();
  seeded = await createTestUser("member");
  probe = await createTestUser("member");
  await deleteCompanies([seeded.orgId, probe.orgId]);
  await seedFromDemo(seeded.orgId);
  await seedProbe(probe.orgId);
}, 60_000);

afterAll(async () => {
  await deleteCompanies([seeded.orgId, probe.orgId]);
}, 60_000);

type Customer = { customer_id: number; name: string; city: string; orders: number; last_order: string | null };

describe("find_customers", { timeout: 120_000 }, () => {
  it("finds a customer by name, in any case, with the id create_order takes", async () => {
    useToken(seeded.token);
    const r = await callTool("find_customers", { search: "amna TRADERS" });
    expect(r.isError).toBeFalsy();
    const found = r.structuredContent.customers as Customer[];
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ name: "Amna Traders", city: "Lahore" });
    expect(found[0]!.customer_id).toBeGreaterThan(0);
    expect(found[0]!.orders).toBeGreaterThan(0);
    // No email: a lookup needs no more than this.
    expect(JSON.stringify(r)).not.toContain("@");
    expect(r.content[0]!.text).toContain(`customer_id ${found[0]!.customer_id}`);
  });

  it("matches every word against the name or the city", async () => {
    useToken(seeded.token);
    const r = await callTool("find_customers", { search: "pharmacy multan" });
    expect((r.structuredContent.customers as Customer[]).map((c) => c.name)).toEqual(["Hira Pharmacy"]);
    const none = await callTool("find_customers", { search: "pharmacy karachi" });
    expect(none.structuredContent.customers).toEqual([]);
    expect(none.content[0]!.text).toContain("never invent");
  });

  it("never treats % or _ as wildcards that match every customer", async () => {
    useToken(seeded.token);
    // Only symbols: no words, so it is refused rather than matching everyone.
    for (const search of ["%", "_", "%_%"]) {
      const r = await callTool("find_customers", { search });
      expect(r.isError, search).toBe(true);
    }
    // Symbols around a name are dropped; the words still match.
    const r = await callTool("find_customers", { search: "%amna_traders%" });
    expect((r.structuredContent.customers as Customer[]).map((c) => c.name)).toEqual(["Amna Traders"]);
  });

  it("never finds another company's customer, even by its exact name", async () => {
    useToken(seeded.token);
    const cross = await callTool("find_customers", { search: PROBE.customer });
    expect(cross.structuredContent.customers).toEqual([]);
    expect(JSON.stringify(cross)).not.toContain(PROBE.city);

    useToken(probe.token);
    const own = await callTool("find_customers", { search: PROBE.customer });
    expect((own.structuredContent.customers as Customer[]).map((c) => c.name)).toEqual([PROBE.customer]);
    const other = await callTool("find_customers", { search: "amna traders" });
    expect(other.structuredContent.customers).toEqual([]);
  });

  it("refuses a company or user in its input, and an empty search", async () => {
    useToken(seeded.token);
    for (const extra of [{ org_id: probe.orgId }, { orgId: probe.orgId }, { user_id: "u1" }]) {
      const r = await callTool("find_customers", { search: "amna", ...extra });
      expect(r.isError, JSON.stringify(extra)).toBe(true);
    }
    const empty = await callTool("find_customers", { search: "the of" });
    expect(empty.isError).toBe(true);
  });
});

describe("find_products by name", { timeout: 120_000 }, () => {
  it("finds a product by the words of its name when no description is embedded", async () => {
    // The demo copy has no embedded descriptions, as in the ChatGPT eval.
    useToken(seeded.token);
    const r = await callTool("find_products", { search: "reams of A4 paper" });
    expect(r.isError, r.content?.[0]?.text).toBeFalsy();
    const names = (r.structuredContent.products as { name: string }[]).map((p) => p.name);
    expect(names).toEqual(["Copy Paper A4 (ream)"]);

    const printers = await callTool("find_products", { search: "label printers" });
    expect((printers.structuredContent.products as { name: string }[]).map((p) => p.name)).toEqual(["Label Printer"]);

    useToken(probe.token);
    const cross = await callTool("find_products", { search: "label printer" });
    expect(cross.structuredContent.products).toEqual([]);
  });
});
