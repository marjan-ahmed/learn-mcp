import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userState, WRITE_LIMIT, WRITE_WINDOW_MS, type UserState } from "../src/state/user-state";
import type { TenantContext } from "../src/tenant";
import { createTestUser, type TestUser } from "./auth";
import { callTool, rpc, useToken } from "./mcp";

// No Neon needed: the limit is checked before a tool does anything else.

const tenantOf = (user: TestUser): TenantContext => ({
  orgId: user.orgId,
  userId: user.userId,
  role: "admin",
  tier: "shared",
  databaseBinding: "HYPERDRIVE",
  requestId: "test",
});

// Valid arguments for every write tool, so each call gets as far as the limit.
const WRITES: Record<string, Record<string, unknown>> = {
  add_to_draft: { items: [{ product_id: 1, quantity: 1 }] },
  clear_draft: {},
  submit_draft: {},
  create_order: { customer_id: 1, items: [{ product_id: 1, quantity: 1 }] },
  add_policy_document: { filename: "returns.md", content: "1. Returns are accepted for 30 days." },
  bulk_import_orders: { csv: "order_ref,order_date,customer_id,product_id,quantity\nA-1,2025-01-01,1,1,1" },
  update_company_settings: { currency: "USD" },
  update_company_playbook: { sales_targets: ["Sell more."] },
  invite_member: { email: "new@example.com", role: "member" },
  remove_member: { email: "old@example.com" },
  start_sales_report: { year: 2026 },
  generate_sales_report: { year: 2026 },
  approve_report: { run_id: "00000000-0000-4000-8000-000000000000" },
  upgrade_plan: { plan: "pro" },
};

// The calls are dated a few minutes ahead, so they can't expire while a slow
// test run is still making requests.
async function spend(user: TestUser, calls: number, now = Date.now() + 10 * WRITE_WINDOW_MS): Promise<void> {
  await runInDurableObject(userState(tenantOf(user)), (state: UserState) => {
    for (let i = 0; i < calls; i++) state.takeWriteSlot(now);
  });
}

describe("write limit", () => {
  it("covers every tool that isn't read-only (guard)", async () => {
    useToken((await createTestUser("admin")).token);
    const listed = await rpc("tools/list", {});
    const writes = (listed.result.tools as { name: string; annotations?: { readOnlyHint?: boolean } }[])
      .filter((t) => !t.annotations?.readOnlyHint)
      .map((t) => t.name);
    expect(writes.sort()).toEqual(Object.keys(WRITES).sort());
  });

  it("refuses every write tool once the minute's calls are used, and says when to retry", async () => {
    const admin = await createTestUser("admin");
    useToken(admin.token);
    await spend(admin, WRITE_LIMIT);

    for (const [tool, args] of Object.entries(WRITES)) {
      const r = await callTool(tool, args);
      expect(r.isError, tool).toBe(true);
      expect(r.content[0]!.text, tool).toMatch(/limit of 20 changes a minute\. Wait \d+ seconds?, then call/);
      expect(r.content[0]!.text, tool).toContain(tool);
    }
    // Reads are not limited.
    expect((await callTool("list_my_companies", {})).isError).toBeFalsy();
  });

  it("counts real calls: the 20th works and the 21st is refused", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    await spend(user, WRITE_LIMIT - 1);
    expect((await callTool("clear_draft", {})).isError).toBeFalsy();
    expect((await callTool("clear_draft", {})).isError).toBe(true);
  });

  it("frees a place 60 seconds after the oldest call, and refused calls don't push it back", async () => {
    const user = await createTestUser("member");
    await runInDurableObject(userState(tenantOf(user)), (state: UserState) => {
      for (let i = 0; i < WRITE_LIMIT; i++) expect(state.takeWriteSlot(1_000 + i).ok).toBe(true);
      expect(state.takeWriteSlot(31_000)).toEqual({ ok: false, retryAfterSeconds: 30 });
      expect(state.takeWriteSlot(1_000 + WRITE_WINDOW_MS - 1).ok).toBe(false);
      expect(state.takeWriteSlot(1_000 + WRITE_WINDOW_MS).ok).toBe(true);
    });
  });

  it("lets exactly 20 through when 30 write calls arrive at the same moment", async () => {
    const user = await createTestUser("member");
    useToken(user.token);
    // All 30 requests are in flight together, as no AI app can promise to do.
    const results = await Promise.all(Array.from({ length: 30 }, () => callTool("clear_draft", {})));
    expect(results.filter((r) => !r.isError)).toHaveLength(WRITE_LIMIT);
    expect(results.filter((r) => r.content[0]!.text.includes("limit of 20 changes a minute"))).toHaveLength(10);
  });

  it("keeps a separate count for each user", async () => {
    const busy = await createTestUser("member");
    const other = await createTestUser("member");
    await spend(busy, WRITE_LIMIT);
    useToken(other.token);
    expect((await callTool("clear_draft", {})).isError).toBeFalsy();
  });
});
