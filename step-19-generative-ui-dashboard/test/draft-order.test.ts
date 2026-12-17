import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { saveOrder } from "../src/sales/create-order";
import { userState } from "../src/state/user-state";
import type { TenantContext } from "../src/tenant";
import { createTestUser, type TestUser } from "./auth";
import { callConfirmed, callTool, useToken } from "./mcp";
import { deleteCompanies, requireDatabase, seedFromDemo, seedProbe } from "./neon";

// The draft tools against the step's Neon branch, with throwaway companies:
//   seeded = a copy of the demo data (405 orders, so the next number is 406)
//   probe  = another company with one customer and one product of its own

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

async function orderCount(orgId: string): Promise<number> {
  const r = await forTenant({ orgId }, (c) => c.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]));
  return r.rows[0]!.n;
}

// The same user as the tools see them, to look into their object directly.
const tenantOf = (user: TestUser): TenantContext => ({
  orgId: user.orgId,
  userId: user.userId,
  role: "member",
  tier: "shared",
  databaseBinding: "HYPERDRIVE",
  requestId: "test",
});

describe("draft order", () => {
  it("builds over several calls, is saved once, and is then cleared", async () => {
    useToken(seeded.token);
    await callTool("add_to_draft", { customer_id: 1, items: [{ product_id: 1, quantity: 2 }] });
    await callTool("add_to_draft", { items: [{ product_id: 1, quantity: 1 }, { product_id: 2, quantity: 4 }] });

    const view = await callTool("view_draft", {});
    expect(view.structuredContent).toMatchObject({ status: "open", customer: { customer_id: 1 } });
    expect(view.structuredContent.lines.map((l: { quantity: number }) => l.quantity)).toEqual([3, 4]);
    expect(await orderCount(seeded.orgId)).toBe(405);

    const saved = await callTool("submit_draft", {});
    expect(saved.isError).toBeFalsy();
    expect(saved.structuredContent).toMatchObject({ order_id: 406, customer_id: 1 });
    expect(await orderCount(seeded.orgId)).toBe(406);
    expect((await callTool("view_draft", {})).structuredContent.status).toBe("empty");

    // A second submit has nothing to save.
    expect((await callTool("submit_draft", {})).isError).toBe(true);
    expect(await orderCount(seeded.orgId)).toBe(406);
  });

  it("does not create a second order when the draft was saved but not cleared", async () => {
    useToken(seeded.token);
    await callTool("add_to_draft", { customer_id: 2, items: [{ product_id: 3, quantity: 1 }] });

    // What a network failure leaves behind: the order is in Neon, the draft is
    // still in the object.
    const tenant = tenantOf(seeded);
    const draft = (await userState(tenant).beginSubmit())!;
    await forTenant(tenant, (c) =>
      saveOrder(c, tenant.orgId, { customerId: 2, orderDate: "2026-12-01", items: draft.lines, draftId: draft.draftId }),
    );
    const before = await orderCount(seeded.orgId);

    // The draft can't change until the submit is finished.
    expect((await callTool("add_to_draft", { items: [{ product_id: 1, quantity: 1 }] })).isError).toBe(true);

    const retried = await callTool("submit_draft", {});
    expect(retried.content[0]!.text).toContain("already saved");
    expect(retried.structuredContent.order_date).toBe("2026-12-01");
    expect(await orderCount(seeded.orgId)).toBe(before);
    expect((await callTool("view_draft", {})).structuredContent.status).toBe("empty");
  });

  it("keeps the draft when it can't be submitted yet, and clears it on request", async () => {
    useToken(seeded.token);
    await callTool("add_to_draft", { items: [{ product_id: 1, quantity: 1 }] });

    const refused = await callTool("submit_draft", {});
    expect(refused.content[0]!.text).toContain("no customer");
    expect((await callTool("view_draft", {})).structuredContent.status).toBe("open");

    expect((await callConfirmed("clear_draft", {})).structuredContent.lines_removed).toBe(1);
    expect((await callTool("view_draft", {})).structuredContent.status).toBe("empty");
  });

  it("never shows one company's draft or products to another", async () => {
    useToken(seeded.token);
    await callTool("add_to_draft", { customer_id: 1, items: [{ product_id: 5, quantity: 1 }] });

    useToken(probe.token);
    expect((await callTool("view_draft", {})).structuredContent.status).toBe("empty");
    // Product 5 exists in the other company only.
    expect((await callTool("add_to_draft", { items: [{ product_id: 5, quantity: 1 }] })).isError).toBe(true);
  });
});
