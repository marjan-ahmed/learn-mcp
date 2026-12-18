import { env, exports } from "cloudflare:workers";
import Stripe from "stripe";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db/tenant";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteCompanies, requireDatabase, withOwner } from "./neon";

// Step 20: paying for a plan. Neon is real; Stripe is a stand-in at the network
// edge (the fetch calls to api.stripe.com), so the real Stripe library builds
// every request and checks every signature, and no test reaches Stripe.

const run = crypto.randomUUID().slice(0, 8);
let A: TestUser;
let memberOfA: TestUser;
let B: TestUser;
let prices: Record<"pro" | "team", string>;

// What "Stripe" holds, and what the server asked it.
const subscriptions = new Map<string, { status: string; price: string }>();
let calls: { method: string; path: string; body: URLSearchParams }[] = [];
let sessionCount = 0;
let stripeDown = false;

function fakeStripe(method: string, path: string): Response {
  if (stripeDown) return Response.json({ error: { type: "api_error", message: "down" } }, { status: 500 });
  if (method === "POST" && path === "/v1/checkout/sessions") {
    const id = `cs_test_${run}_${++sessionCount}`;
    return Response.json({ id, object: "checkout.session", url: `https://checkout.stripe.com/c/pay/${id}`, expires_at: Math.floor(Date.now() / 1000) + 3600 });
  }
  if (method === "POST" && path.endsWith("/expire")) return Response.json({ id: path.split("/")[4], object: "checkout.session", status: "expired" });
  if (method === "POST" && path === "/v1/billing_portal/sessions") return Response.json({ id: "bps_1", object: "billing_portal.session", url: "https://billing.stripe.com/p/session/test" });
  const sub = path.match(/^\/v1\/subscriptions\/(.+)$/)?.[1];
  const found = sub ? subscriptions.get(sub) : undefined;
  if (found) {
    return Response.json({ id: sub, object: "subscription", customer: `cus_${sub}`, status: found.status, items: { object: "list", data: [{ id: "si_1", price: { id: found.price } }] } });
  }
  return Response.json({ error: { type: "invalid_request_error", code: "resource_missing", message: "No such object" } }, { status: 404 });
}

beforeAll(async () => {
  requireDatabase();
  // Both companies start on Free: these tests are about paying.
  A = await createTestUser("admin", undefined, "free");
  memberOfA = await createTestUser("member", A.orgId);
  B = await createTestUser("admin", undefined, "free");
  // Use the sandbox's price IDs if `npm run stripe:setup` has stored them, and
  // stand-ins (removed again below) if it hasn't, as in CI.
  prices = await withOwner(async (o) => {
    await o.query("UPDATE plans SET stripe_price_id = 'price_vitest_' || plan WHERE price_cents > 0 AND stripe_price_id IS NULL");
    const { rows } = await o.query<{ plan: "pro" | "team"; id: string }>("SELECT plan, stripe_price_id AS id FROM plans WHERE price_cents > 0");
    return Object.fromEntries(rows.map((r) => [r.plan, r.id])) as Record<"pro" | "team", string>;
  });
});

afterAll(async () => {
  await deleteCompanies([A.orgId, B.orgId]);
  await withOwner((o) => o.query("UPDATE plans SET stripe_price_id = NULL WHERE stripe_price_id LIKE 'price_vitest_%'"));
});

beforeEach(() => {
  calls = [];
  stripeDown = false;
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input as RequestInfo, init as RequestInit);
    const url = new URL(request.url);
    if (url.hostname !== "api.stripe.com") return realFetch(request);
    calls.push({ method: request.method, path: url.pathname, body: new URLSearchParams(await request.text()) });
    return fakeStripe(request.method, url.pathname);
  });
});
afterEach(() => vi.restoreAllMocks());

const T0 = Math.floor(Date.now() / 1000) - 1000;
let eventCount = 0;
type EventInput = { id?: string; type: string; created: number; object: Record<string, unknown>; livemode?: boolean };

async function deliver(input: EventInput, options: { secret?: string; tamper?: boolean; signature?: null } = {}): Promise<{ status: number; body: any }> {
  const payload = JSON.stringify({
    id: input.id ?? `evt_${run}_${++eventCount}`,
    object: "event",
    type: input.type,
    created: input.created,
    livemode: input.livemode ?? false,
    data: { object: input.object },
  });
  const header = await Stripe.webhooks.generateTestHeaderStringAsync({ payload, secret: options.secret ?? env.STRIPE_WEBHOOK_SECRET });
  const res = await exports.default.fetch(
    new Request("https://example.com/stripe/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", ...(options.signature === null ? {} : { "stripe-signature": header }) },
      body: options.tamper ? payload.replace("paid", "PAID") : payload,
    }),
  );
  return { status: res.status, body: await res.json() };
}

const planOf = (orgId: string) =>
  forTenant({ orgId }, async (c) => (await c.query("SELECT plan, status, stripe_subscription_id AS sub FROM company_plans WHERE org_id = $1", [orgId])).rows[0] ?? null);

async function startCheckout(user: TestUser, plan: "pro" | "team"): Promise<string> {
  useToken(user.token);
  const result = await callTool("upgrade_plan", { plan });
  expect(result.isError, JSON.stringify(result)).toBeFalsy();
  return (result.structuredContent as { url: string }).url.split("/").pop()!;
}

const completed = (session: string, sub: string, extra: Record<string, unknown> = {}) => ({ id: session, object: "checkout.session", subscription: sub, payment_status: "paid", ...extra });

describe("the Checkout link", () => {
  it("refuses a member, and never calls Stripe", async () => {
    useToken(memberOfA.token);
    const result = await callTool("upgrade_plan", { plan: "pro" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/403 Forbidden: only company admins/);
    expect(calls).toEqual([]);
  });

  it("is made for the plan's price, recorded against the admin's company, and changes no plan", async () => {
    const session = await startCheckout(A, "pro");
    const body = calls.find((c) => c.path === "/v1/checkout/sessions")!.body;
    expect(body.get("mode")).toBe("subscription");
    expect(body.get("line_items[0][price]")).toBe(prices.pro);
    // Nothing in the session names the company: our own record does.
    expect(body.toString()).not.toContain(A.orgId);
    expect([...body.keys()].some((k) => k.startsWith("metadata") || k === "client_reference_id" || k.startsWith("payment_method_types"))).toBe(false);

    const sql = "SELECT session_id, user_id, plan FROM checkout_sessions WHERE session_id = $1";
    expect((await forTenant({ orgId: A.orgId }, (c) => c.query(sql, [session]))).rows).toEqual([{ session_id: session, user_id: A.userId, plan: "pro" }]);
    // Row-level security hides the record from another company.
    expect((await forTenant({ orgId: B.orgId }, (c) => c.query(sql, [session]))).rows).toEqual([]);
    expect(await planOf(A.orgId)).toBeNull();
  });

  it("closes the company's earlier link when a new one is made", async () => {
    const first = await startCheckout(A, "pro");
    await startCheckout(A, "team");
    expect(calls.map((c) => c.path)).toContain(`/v1/checkout/sessions/${first}/expire`);
  });

  it("gives a clear error when Stripe is down, and records nothing", async () => {
    stripeDown = true;
    useToken(B.token);
    const result = await callTool("upgrade_plan", { plan: "pro" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/Nothing was charged/);
    expect((await forTenant({ orgId: B.orgId }, (c) => c.query("SELECT 1 FROM checkout_sessions WHERE org_id = $1", [B.orgId]))).rows).toEqual([]);
  });
});

describe("the webhook's signature", () => {
  const event: EventInput = { type: "checkout.session.completed", created: T0, object: completed("cs_unknown", "sub_unknown") };

  it("refuses a missing, wrong or altered signature, a live-mode event and a GET", async () => {
    expect((await deliver(event, { signature: null })).status).toBe(400);
    expect((await deliver(event, { secret: "whsec_someone_else" })).status).toBe(400);
    expect((await deliver(event, { tamper: true })).status).toBe(400);
    expect((await deliver({ ...event, livemode: true })).status).toBe(400);
    expect((await exports.default.fetch(new Request("https://example.com/stripe/webhook"))).status).toBe(405);
  });

  it("ignores a signed event for a session this server never made", async () => {
    expect(await deliver(event)).toMatchObject({ status: 200, body: { outcome: "ignored" } });
  });
});

describe("changing the plan", () => {
  const sub = `sub_${run}_a`;

  it("follows the stored record, not the metadata, and handles a repeat once", async () => {
    const session = await startCheckout(A, "pro");
    subscriptions.set(sub, { status: "active", price: prices.pro });
    const event: EventInput = {
      id: `evt_${run}_paid`,
      type: "checkout.session.completed",
      created: T0 + 10,
      object: completed(session, sub, { metadata: { org_id: B.orgId }, client_reference_id: B.orgId }),
    };
    // Two copies at the same moment: the company's lock lets one through.
    const outcomes = (await Promise.all([deliver(event), deliver(event)])).map((r) => r.body.outcome).sort();
    expect(outcomes).toEqual(["applied", "duplicate"]);
    expect(await planOf(A.orgId)).toEqual({ plan: "pro", status: "active", sub });
    expect(await planOf(B.orgId)).toBeNull();

    const audit = await forTenant({ orgId: A.orgId }, (c) => c.query("SELECT actor, code FROM audit_log WHERE org_id = $1 AND request_id = $2 ORDER BY code", [A.orgId, event.id]));
    expect(audit.rows).toEqual([
      { actor: "service:stripe-webhook", code: "duplicate" },
      { actor: "service:stripe-webhook", code: "plan_pro" },
    ]);
  });

  it("sends a company that already pays to the customer portal, not a second Checkout", async () => {
    useToken(A.token);
    const result = await callTool("upgrade_plan", { plan: "team" });
    expect(result.structuredContent).toMatchObject({ status: "manage_existing_subscription", url: "https://billing.stripe.com/p/session/test" });
    expect(calls.map((c) => c.path)).toEqual(["/v1/billing_portal/sessions"]);
  });

  it("keeps nothing from a failed delivery, so Stripe's retry works", async () => {
    subscriptions.set(sub, { status: "active", price: prices.team });
    const event: EventInput = { id: `evt_${run}_retry`, type: "customer.subscription.updated", created: T0 + 20, object: { id: sub } };
    stripeDown = true;
    expect((await deliver(event)).status).toBe(500);
    expect((await planOf(A.orgId))!.plan).toBe("pro");
    stripeDown = false;
    expect((await deliver(event)).body.outcome).toBe("applied");
    expect((await planOf(A.orgId))!.plan).toBe("team");
  });

  it("keeps the plan while Stripe retries a failed card", async () => {
    subscriptions.set(sub, { status: "past_due", price: prices.team });
    await deliver({ type: "customer.subscription.updated", created: T0 + 30, object: { id: sub } });
    expect(await planOf(A.orgId)).toMatchObject({ plan: "team", status: "past_due" });
  });

  it("goes back to Free on a cancellation, and an older event can't undo that", async () => {
    subscriptions.set(sub, { status: "canceled", price: prices.team });
    expect((await deliver({ type: "customer.subscription.deleted", created: T0 + 50, object: { id: sub } })).body.outcome).toBe("applied");
    // Even if Stripe would now say "active", the older event isn't looked at.
    subscriptions.set(sub, { status: "active", price: prices.team });
    expect((await deliver({ type: "customer.subscription.updated", created: T0 + 40, object: { id: sub } })).body.outcome).toBe("stale");
    expect(await planOf(A.orgId)).toMatchObject({ plan: "free", status: "canceled" });
  });

  it("waits for the money when the payment method is slow", async () => {
    const session = await startCheckout(B, "pro");
    const slow = `sub_${run}_b`;
    subscriptions.set(slow, { status: "active", price: prices.pro });
    const pending = await deliver({ type: "checkout.session.completed", created: T0 + 10, object: completed(session, slow, { payment_status: "unpaid" }) });
    expect(pending.body.outcome).toBe("unpaid");
    expect(await planOf(B.orgId)).toBeNull();
    await deliver({ type: "checkout.session.async_payment_succeeded", created: T0 + 60, object: completed(session, slow) });
    expect(await planOf(B.orgId)).toMatchObject({ plan: "pro" });
  });
});

describe("what the connector role may do", () => {
  it("can't edit the plans, or a record of a session or event", async () => {
    for (const sql of ["UPDATE plans SET monthly_calls = 1", "UPDATE checkout_sessions SET org_id = org_id", "DELETE FROM stripe_events", "DELETE FROM company_plans"]) {
      await expect(forTenant({ orgId: A.orgId }, (c) => c.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
  });
});
