import { runInDurableObject } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classify } from "../src/audit";
import { forTenant } from "../src/db/tenant";
import { runOutboxRelay } from "../src/events/relay";
import { RATE_LIMITS, userState, type UserState } from "../src/state/user-state";
import type { TenantContext } from "../src/tenant";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteCompanies, requireDatabase, seedProbe, withOwner } from "./neon";

// Step 16: the audit log (SECURITY.md R9) and the per-user rate limits (R8).

let A: TestUser; // admin of company A
let A2: TestUser; // a member of company A
let B: TestUser; // admin of company B

beforeAll(async () => {
  requireDatabase();
  A = await createTestUser("admin");
  A2 = await createTestUser("member", A.orgId);
  B = await createTestUser("admin");
  await deleteCompanies([A.orgId, B.orgId]);
  await seedProbe(A.orgId);
  await seedProbe(B.orgId);
}, 120_000);

afterAll(async () => {
  await deleteCompanies([A.orgId, B.orgId]);
}, 120_000);

type Row = { actor: string; actor_type: string; tool: string; outcome: string; code: string | null; arg_keys: string[]; request_id: string; at: Date };

// The newest audit row of one tool, read as the company itself (RLS applies).
async function lastRow(orgId: string, tool: string): Promise<Row | undefined> {
  const r = await forTenant({ orgId }, (c) =>
    c.query<Row>("SELECT actor, actor_type, tool, outcome, code, arg_keys, request_id, at FROM audit_log WHERE org_id = $1 AND tool = $2 ORDER BY id DESC LIMIT 1", [orgId, tool]),
  );
  return r.rows[0];
}

const tenantOf = (user: TestUser): TenantContext => ({
  orgId: user.orgId,
  userId: user.userId,
  role: "member",
  tier: "shared",
  databaseBinding: "HYPERDRIVE",
  requestId: "test",
});

describe("the audit log", () => {
  it("records a successful call: who, which tool, when, ok, and argument names only", async () => {
    useToken(A.token);
    const before = Date.now() - 5_000;
    expect((await callTool("list_orders", { limit: 5 })).isError).toBeFalsy();
    const row = (await lastRow(A.orgId, "list_orders"))!;
    expect(row).toMatchObject({ actor: A.userId, actor_type: "user", outcome: "ok", code: null, arg_keys: ["limit"] });
    expect(row.request_id.length).toBeGreaterThan(0);
    expect(row.at.getTime()).toBeGreaterThan(before);
  }, 60_000);

  it("records a refused call with a short code", async () => {
    useToken(A2.token); // a member: invite_member is admins only
    expect((await callTool("invite_member", { email: `someone-${crypto.randomUUID()}@example.com` })).isError).toBe(true);
    expect(await lastRow(A.orgId, "invite_member")).toMatchObject({ actor: A2.userId, outcome: "refused", code: "forbidden" });
  }, 60_000);

  it("records a call that failed inside the tool", async () => {
    useToken(A.token);
    // A well-formed import ID that isn't one of this company's imports.
    expect((await callTool("get_import_status", { import_id: crypto.randomUUID() })).isError).toBe(true);
    expect(await lastRow(A.orgId, "get_import_status")).toMatchObject({ outcome: "refused", code: "tool_error" });
  }, 60_000);

  it("never stores argument values: no email, no CSV, no confirmation word or token", async () => {
    useToken(A.token);
    const email = `private-${crypto.randomUUID()}@example.com`;
    await callTool("invite_member", { email, role: "member" });
    await callTool("remove_member", { email, confirm_text: email, confirmation_token: "v1.not.valid" });
    await callTool("bulk_import_orders", { csv: "order_ref,order_date,customer_id,product_id,quantity\nSECRET-REF,2026-11-02,1,1,1" });
    const all = await forTenant({ orgId: A.orgId }, (c) => c.query("SELECT row_to_json(a)::text AS j FROM audit_log a WHERE org_id = $1", [A.orgId]));
    const text = all.rows.map((r) => r.j as string).join("\n");
    expect(text).not.toContain(email);
    expect(text).not.toContain("SECRET-REF");
    expect(text).not.toContain("v1.not.valid");
    expect(text).not.toMatch(/@example\.com/);
    expect((await lastRow(A.orgId, "remove_member"))!.arg_keys.sort()).toEqual(["confirm_text", "confirmation_token", "email"]);
  }, 120_000);

  it("is invisible to another company, and append-only for the server", async () => {
    const seenByB = await forTenant({ orgId: B.orgId }, (c) => c.query("SELECT count(*)::int AS n FROM audit_log WHERE org_id = $1", [A.orgId]));
    expect(seenByB.rows[0]!.n).toBe(0);
    await expect(forTenant({ orgId: A.orgId }, (c) => c.query("DELETE FROM audit_log WHERE org_id = $1", [A.orgId]))).rejects.toThrow(/permission denied/);
    await expect(forTenant({ orgId: A.orgId }, (c) => c.query("UPDATE audit_log SET outcome = 'ok' WHERE org_id = $1", [A.orgId]))).rejects.toThrow(/permission denied/);
  }, 60_000);

  it("records a scheduled job under its service identity", async () => {
    // An event whose first publish never happened, written two minutes ago.
    await withOwner((owner) =>
      owner.query(
        `INSERT INTO event_outbox (org_id, name, dedupe_key, payload, user_id, request_id, occurred_at)
         VALUES ($1, 'order.created', $2, '{}'::jsonb, $3, 'audit-test', now() - interval '2 minutes')`,
        [A.orgId, `order:audit-${crypto.randomUUID()}`, A.userId],
      ),
    );
    await runOutboxRelay();
    expect(await lastRow(A.orgId, "cron:outbox-relay")).toMatchObject({ actor: "service:outbox-relay", actor_type: "service", outcome: "ok" });
  }, 120_000);

  it("sorts the server's own error sentences into outcomes", () => {
    const err = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
    expect(classify({ content: [] })).toEqual({ outcome: "ok", code: null });
    // A confirmation refusal records its exact reason, never the code or word.
    expect(classify({ isError: true, content: [{ type: "text", text: "Nothing was changed. x" }], _meta: { "stockroom/refusal": "expired" } })).toEqual({
      outcome: "refused",
      code: "expired",
    });
    expect(classify({ resultType: "input_required" })).toEqual({ outcome: "input_required", code: "confirmation" });
    expect(classify(err("The sales database didn't respond just now. Nothing was changed."))).toEqual({ outcome: "error", code: "unavailable" });
    expect(classify(err("Nothing was done: you have reached the limit of 300 reads per minute."))).toEqual({ outcome: "refused", code: "rate_limited" });
  });
});

describe("per-user rate limits", () => {
  // Fills one user's read window, as if they had just made the maximum.
  async function useUpReads(user: TestUser): Promise<void> {
    await runInDurableObject(userState(tenantOf(user)), (_instance: UserState, state: DurableObjectState) => {
      const now = Date.now();
      for (let i = 0; i < RATE_LIMITS.read.limit; i++) state.storage.sql.exec("INSERT INTO rate_calls (kind, at) VALUES ('read', ?)", now - i);
    });
  }

  it("refuses the call over the limit with a retry time, and audits it", async () => {
    const C = await createTestUser("member", A.orgId);
    await useUpReads(C);
    useToken(C.token);
    const res = await callTool("list_orders", {});
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/reached the limit of 300 reads per minute\. Wait \d+ seconds?/);
    expect(await lastRow(A.orgId, "list_orders")).toMatchObject({ actor: C.userId, outcome: "refused", code: "rate_limited" });
  }, 60_000);

  it("leaves another user of the same company, and another company, unaffected", async () => {
    const C = await createTestUser("member", A.orgId);
    await useUpReads(C);
    useToken(A2.token);
    expect((await callTool("list_orders", {})).isError).toBeFalsy();
    useToken(B.token);
    expect((await callTool("list_orders", {})).isError).toBeFalsy();
  }, 60_000);

  it("opens again once the window has passed", async () => {
    const C = await createTestUser("member", A.orgId);
    await runInDurableObject(userState(tenantOf(C)), (state: UserState) => {
      const t0 = 1_000_000;
      for (let i = 0; i < RATE_LIMITS.search.limit; i++) expect(state.takeSlot("search", t0).ok).toBe(true);
      const refused = state.takeSlot("search", t0 + 1_000);
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.retryAfterSeconds).toBe(59);
      // Other kinds are counted apart.
      expect(state.takeSlot("read", t0 + 1_000).ok).toBe(true);
      expect(state.takeSlot("search", t0 + RATE_LIMITS.search.windowMs + 1).ok).toBe(true);
    });
  });

  it("limits confirmation attempts, so the word can't be guessed by trying", async () => {
    const C = await createTestUser("member", A.orgId);
    await runInDurableObject(userState(tenantOf(C)), async (state: UserState) => {
      // clear_draft only asks for a confirmation when there is a draft.
      await state.addToDraft(null, [{ productId: 1, quantity: 1 }]);
      for (let i = 0; i < RATE_LIMITS.confirm.limit; i++) state.takeSlot("confirm");
    });
    useToken(C.token);
    const res = await callTool("clear_draft", { confirmation_token: "v1.x.y", confirm_text: "CLEAR" });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/limit of 10 confirmation attempts per 5 minutes/);
  }, 60_000);
});
