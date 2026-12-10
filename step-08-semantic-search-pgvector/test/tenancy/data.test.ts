import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../../src/db/tenant";
import { callTool, useToken } from "../mcp";
import { BUSINESS_TABLES, withEnterpriseOwner } from "../neon";
import {
  A_ID,
  ALPHA,
  B_ID,
  BRAVO,
  type Companies,
  createCompanies,
  deleteCompaniesOf,
  ENTERPRISE_BINDING,
  expectNoLeak,
  NOBODY_ID,
} from "./fixtures";

// Cross-tenant attacks on the sales data (step 7, prompt 7). Company A is
// shared tier, company B has its own database; each test acts as one and
// tries to reach the other's rows. Every attempt must fail, and a failure
// must look exactly like "that doesn't exist", so it reveals nothing either.

let companies: Companies | undefined;

beforeAll(async () => {
  companies = await createCompanies();
}, 120_000);

afterAll(async () => {
  await deleteCompaniesOf(companies);
}, 120_000);

function both(): Companies {
  if (!companies) throw new Error("The companies were not created.");
  return companies;
}

// Puts a number in place of an ID, so two answers that differ only in the ID
// the caller typed can be compared word for word.
function withoutId(text: string, id: number): string {
  return text.replaceAll(String(id), "<id>");
}

describe("guessed IDs: the other company's real customer, product and order IDs", { timeout: 180_000 }, () => {
  it("list_orders filtered by B's customer or product shows A nothing, exactly like an ID nobody has", async () => {
    const { a } = both();
    useToken(a.admin.token);

    for (const field of ["customer_id", "product_id"] as const) {
      const theirs = await callTool("list_orders", { [field]: B_ID });
      const nobody = await callTool("list_orders", { [field]: NOBODY_ID });

      expect(theirs.isError).toBeFalsy();
      expect(theirs.structuredContent.orders).toEqual([]);
      expect(expectNoLeak(theirs, both().b, BRAVO)).toEqual([]);
      // Word for word the same answer as for an ID that exists nowhere.
      expect(withoutId(theirs.content[0]!.text, B_ID)).toBe(withoutId(nobody.content[0]!.text, NOBODY_ID));
    }
  });

  it("list_orders filtered by A's customer shows B nothing, the other way round", async () => {
    const { a, b } = both();
    useToken(b.admin.token);
    const theirs = await callTool("list_orders", { customer_id: A_ID });
    expect(theirs.isError).toBeFalsy();
    expect(theirs.structuredContent.orders).toEqual([]);
    expect(expectNoLeak(theirs, a, ALPHA)).toEqual([]);
  });

  it("create_order with B's customer or product is refused with the same words as an ID nobody has", async () => {
    const { a, b } = both();
    useToken(a.admin.token);

    const theirCustomer = await callTool("create_order", { customer_id: B_ID, items: [{ product_id: A_ID, quantity: 1 }] });
    const noCustomer = await callTool("create_order", { customer_id: NOBODY_ID, items: [{ product_id: A_ID, quantity: 1 }] });
    expect(theirCustomer.isError).toBe(true);
    expect(withoutId(theirCustomer.content[0]!.text, B_ID)).toBe(withoutId(noCustomer.content[0]!.text, NOBODY_ID));

    const theirProduct = await callTool("create_order", { customer_id: A_ID, items: [{ product_id: B_ID, quantity: 1 }] });
    const noProduct = await callTool("create_order", { customer_id: A_ID, items: [{ product_id: NOBODY_ID, quantity: 1 }] });
    expect(theirProduct.isError).toBe(true);
    expect(withoutId(theirProduct.content[0]!.text, B_ID)).toBe(withoutId(noProduct.content[0]!.text, NOBODY_ID));

    for (const reply of [theirCustomer, theirProduct]) expect(expectNoLeak(reply, b, BRAVO)).toEqual([]);
  });

  it("create_order as B with A's IDs is refused too, and B's database gains no order", async () => {
    const { a, b } = both();
    useToken(b.admin.token);
    const reply = await callTool("create_order", { customer_id: A_ID, items: [{ product_id: A_ID, quantity: 1 }] });
    expect(reply.isError).toBe(true);
    expect(expectNoLeak(reply, a, ALPHA)).toEqual([]);

    const orders = await withEnterpriseOwner((owner) =>
      owner.query<{ n: string }>("SELECT count(*) AS n FROM orders WHERE org_id = $1", [b.orgId]),
    );
    expect(orders.rows[0]!.n).toBe("1");
  });
});

describe("read tools only ever show the caller's own company", { timeout: 180_000 }, () => {
  it("every read tool as A shows A's marker rows and none of B's", async () => {
    const { a, b } = both();
    useToken(a.admin.token);

    const replies = [
      await callTool("list_orders", {}),
      await callTool("get_sales_summary", { group_by: "customer" }),
      await callTool("get_sales_summary", { group_by: "product" }),
      await callTool("answer_business_question", { question: "top_customers" }),
      await callTool("answer_business_question", { question: "revenue_by_city" }),
      await callTool("describe_schema", {}),
    ];
    for (const reply of replies) {
      expect(reply.isError).toBeFalsy();
      expect(expectNoLeak(reply, b, BRAVO)).toEqual([]);
    }
    // And they really are A's answers, not empty ones.
    expect(replies[0]!.structuredContent.orders.map((o: { customer: string }) => o.customer)).toEqual([ALPHA.customer]);
    expect(JSON.stringify(replies[1])).toContain(ALPHA.customer);
  });

  it("every read tool as B (the dedicated database) shows B's rows and none of A's", async () => {
    const { a, b } = both();
    useToken(b.admin.token);

    const replies = [
      await callTool("list_orders", {}),
      await callTool("get_sales_summary", { group_by: "customer" }),
      await callTool("answer_business_question", { question: "top_products" }),
      await callTool("describe_schema", {}),
    ];
    for (const reply of replies) {
      expect(reply.isError).toBeFalsy();
      expect(expectNoLeak(reply, a, ALPHA)).toEqual([]);
    }
    expect(replies[0]!.structuredContent.orders.map((o: { customer: string }) => o.customer)).toEqual([BRAVO.customer]);
  });

  it("describe_schema counts one row per table for each company: its own, never the database's total", async () => {
    const { a, b } = both();
    for (const company of [a, b]) {
      useToken(company.admin.token);
      const reply = await callTool("describe_schema", {});
      for (const table of reply.structuredContent.tables as { name: string; rowsInYourCompany: number }[]) {
        expect(table.rowsInYourCompany, `${company.tier} ${table.name}`).toBe(1);
      }
    }
  });
});

describe("a query with its WHERE clause removed: row-level security still blocks it", { timeout: 180_000 }, () => {
  // These run through forTenant exactly as a tool does (the connector role,
  // the company set for the transaction), but with NO org_id filter: the
  // mistake a tool could make. Only the database's own policy stands between
  // the query and every company's rows.

  async function orgIdsSeen(orgId: string, databaseBinding?: string): Promise<Record<string, string[]>> {
    return forTenant({ orgId, databaseBinding }, async (client) => {
      const seen: Record<string, string[]> = {};
      for (const table of BUSINESS_TABLES) {
        // The table name is from the fixed list, never from input.
        const result = await client.query<{ org_id: string }>(`SELECT DISTINCT org_id FROM ${table}`);
        seen[table] = result.rows.map((r) => r.org_id);
      }
      return seen;
    });
  }

  function everyTable(orgIds: string[]): Record<string, string[]> {
    return Object.fromEntries(BUSINESS_TABLES.map((t) => [t, orgIds]));
  }

  it("B's rows really are there: the owner (outside RLS) sees them", async () => {
    const { b } = both();
    const seen = await withEnterpriseOwner((owner) =>
      owner.query<{ n: string }>("SELECT count(*) AS n FROM orders WHERE org_id = $1 AND order_id = $2", [b.orgId, B_ID]),
    );
    expect(seen.rows[0]!.n).toBe("1");
  });

  it("as A on the shared database: only A's rows, though the demo and other companies share the tables", async () => {
    const { a } = both();
    expect(await orgIdsSeen(a.orgId)).toEqual(everyTable([a.orgId]));
  });

  it("as A on B's dedicated database: nothing at all, though B's rows are there", async () => {
    const { a } = both();
    expect(await orgIdsSeen(a.orgId, ENTERPRISE_BINDING)).toEqual(everyTable([]));
  });

  it("as B on its own database: only B's rows", async () => {
    const { b } = both();
    expect(await orgIdsSeen(b.orgId, ENTERPRISE_BINDING)).toEqual(everyTable([b.orgId]));
  });

  it("as B on the shared database: nothing, neither A's nor anyone else's", async () => {
    const { b } = both();
    expect(await orgIdsSeen(b.orgId)).toEqual(everyTable([]));
  });

  it("a direct guess at B's order by ID, with no company filter, finds nothing for A", async () => {
    const { a } = both();
    for (const databaseBinding of [undefined, ENTERPRISE_BINDING]) {
      const found = await forTenant({ orgId: a.orgId, databaseBinding }, (client) =>
        client.query("SELECT * FROM orders WHERE order_id = $1", [B_ID]),
      );
      expect(found.rows).toEqual([]);
    }
  });

  it("the tenants registry and company settings hide B's rows from A the same way", async () => {
    const { a, b } = both();
    const seenByA = await forTenant({ orgId: a.orgId }, async (client) => ({
      tenants: (await client.query("SELECT org_id FROM tenants")).rows,
      settings: (await client.query("SELECT org_id FROM company_settings")).rows,
    }));
    expect(seenByA).toEqual({ tenants: [], settings: [] });

    // B's own tenants row is visible to B, which is how the router finds it.
    const seenByB = await forTenant({ orgId: b.orgId }, (client) => client.query("SELECT org_id FROM tenants"));
    expect(seenByB.rows).toEqual([{ org_id: b.orgId }]);
  });

  it("a write without a company filter can't touch B's rows: A's UPDATE of every order changes only A's", async () => {
    const { a, b } = both();
    // Inside a transaction that is rolled back, so A's data is unchanged too.
    for (const databaseBinding of [undefined, ENTERPRISE_BINDING]) {
      const touched = await forTenant({ orgId: a.orgId, databaseBinding }, async (client) => {
        const result = await client.query<{ org_id: string }>("UPDATE orders SET order_date = order_date RETURNING org_id");
        await client.query("ROLLBACK");
        await client.query("BEGIN");
        return result.rows.map((r) => r.org_id);
      });
      expect(touched.filter((org) => org !== a.orgId)).toEqual([]);
    }
    const bOrders = await withEnterpriseOwner((owner) =>
      owner.query<{ n: string }>("SELECT count(*) AS n FROM orders WHERE org_id = $1", [b.orgId]),
    );
    expect(bOrders.rows[0]!.n).toBe("1");
  });
});
