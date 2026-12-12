import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { companyEvents } from "../src/events/company-events";
import { processEventsMessage } from "../src/events/consumer";
import { recordOrderEvents } from "../src/events/outbox";
import { checkWebhookUrl, isPublicIp, postSigned, verifyEndpoint, type Fetcher } from "../src/events/webhook";
import { saveOrder, type NewOrder } from "../src/sales/create-order";
import { createTestUser, removeMember, setRole, type TestUser } from "./auth";
import { callTool, rpc, useToken } from "./mcp";
import { deleteCompanies, requireDatabase, seedProbe, withOwner } from "./neon";

// Step 15 prompt 4: events written to the outbox in the order's transaction,
// delivered through the queue consumer, and kept inside one company.
//
// Three throwaway probe companies (customer 1 and product 1 at 9,999.00 each):
//   A  orders through create_order and saveOrder
//   B  the other company, which must never see A's events
//   C  has a webhook subscription, for the consumer tests
// The consumer is called directly with a fake fetch and DNS, so no test sends
// a request outside the runtime. Every row is deleted in afterAll.

let A: TestUser;
let B: TestUser;
let C: TestUser;
let C2: TestUser; // a second member of C, removed mid-test
const MONTH_DATE = "2026-11-10"; // probe companies have no orders in November
const SECRET = `whsec_${btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)))}`;

beforeAll(async () => {
  requireDatabase();
  A = await createTestUser("member");
  B = await createTestUser("member");
  C = await createTestUser("admin");
  C2 = await createTestUser("member", C.orgId);
  await deleteCompanies([A.orgId, B.orgId, C.orgId]);
  for (const t of [A, B, C]) await seedProbe(t.orgId);
}, 120_000);

afterAll(async () => {
  await deleteCompanies([A.orgId, B.orgId, C.orgId]);
}, 120_000);

type OutboxRow = { name: string; dedupe_key: string; payload: Record<string, unknown>; user_id: string };

async function outbox(orgId: string): Promise<OutboxRow[]> {
  return forTenant({ orgId }, async (client) => {
    const { rows } = await client.query<OutboxRow>("SELECT name, dedupe_key, payload, user_id FROM event_outbox WHERE org_id = $1 ORDER BY seq", [orgId]);
    return rows;
  });
}

const envelopeOf = (t: TestUser) => ({ orgId: t.orgId, userId: t.userId, requestId: `test-${crypto.randomUUID()}` });

function order(t: TestUser, extra: Partial<NewOrder> = {}): NewOrder {
  return { customerId: 1, orderDate: MONTH_DATE, items: [{ productId: 1, quantity: 1 }], events: { envelope: envelopeOf(t), orderCreated: true }, ...extra };
}

async function setThreshold(orgId: string, value: number): Promise<void> {
  await withOwner((owner) =>
    owner.query(
      `INSERT INTO company_settings (org_id, monthly_sales_threshold) VALUES ($1, $2)
       ON CONFLICT (org_id) DO UPDATE SET monthly_sales_threshold = EXCLUDED.monthly_sales_threshold`,
      [orgId, value],
    ),
  );
}

describe("the outbox is written in the order's transaction", () => {
  it("create_order records one order.created with only the small payload", async () => {
    useToken(A.token);
    const before = (await outbox(A.orgId)).length;
    const result = await callTool("create_order", { customer_id: 1, order_date: "2026-10-01", items: [{ product_id: 1, quantity: 2 }] });
    expect(result.isError).toBeFalsy();
    const rows = await outbox(A.orgId);
    expect(rows.length).toBe(before + 1);
    const ev = rows.at(-1)!;
    expect(ev.name).toBe("order.created");
    expect(ev.user_id).toBe(A.userId);
    // Exactly these keys: no city, email, lines, company or user.
    expect(Object.keys(ev.payload).sort()).toEqual(["currency", "customer_name", "order_date", "order_id", "total"]);
    expect(ev.payload).toMatchObject({ total: 19998, currency: "USD", customer_name: "Probe Imports Ltd" });
  });

  it("a rolled-back order leaves no event", async () => {
    const before = (await outbox(A.orgId)).length;
    await expect(
      forTenant({ orgId: A.orgId }, async (client) => {
        const saved = await saveOrder(client, A.orgId, order(A));
        expect(saved.ok && saved.eventIds.length).toBe(1);
        throw new Error("rollback on purpose");
      }),
    ).rejects.toThrow("rollback on purpose");
    expect((await outbox(A.orgId)).length).toBe(before);
  });

  it("saving the same draft twice records the event once", async () => {
    const draftId = crypto.randomUUID();
    const first = await forTenant({ orgId: A.orgId }, (client) => saveOrder(client, A.orgId, order(A, { draftId })));
    const second = await forTenant({ orgId: A.orgId }, (client) => saveOrder(client, A.orgId, order(A, { draftId })));
    expect(first.ok && first.eventIds.length).toBe(1);
    expect(second.ok && second.alreadySaved && second.eventIds).toEqual([]);
  });
});

describe("sales.threshold_reached", () => {
  it("fires once per month and value, again when raised, and counts imports without order.created", async () => {
    await setThreshold(B.orgId, 15000);
    const save = (orderCreated: boolean) =>
      forTenant({ orgId: B.orgId }, (client) => saveOrder(client, B.orgId, { ...order(B), events: { envelope: envelopeOf(B), orderCreated } }));

    await save(false); // 9,999: below; an import sends no order.created either
    expect(await outbox(B.orgId)).toEqual([]);

    await save(false); // 19,998: crosses 15,000
    await save(true); // 29,997: already sent for 15,000
    let rows = await outbox(B.orgId);
    expect(rows.map((r) => r.name)).toEqual(["sales.threshold_reached", "order.created"]);
    expect(rows[0]!.payload).toEqual({ month: "2026-11", total: 19998, threshold: 15000, currency: "USD" });

    await setThreshold(B.orgId, 25000);
    await save(false); // 39,996: the new value fires once
    rows = await outbox(B.orgId);
    expect(rows.filter((r) => r.name === "sales.threshold_reached").map((r) => r.dedupe_key)).toEqual([
      "threshold:2026-11:15000.00",
      "threshold:2026-11:25000.00",
    ]);
  });
});

describe("events/list and events/poll", () => {
  it("lists both events with the modes this server serves", async () => {
    useToken(A.token);
    const { result } = await rpc("events/list", {});
    expect(result.events.map((e: { name: string }) => e.name)).toEqual(["order.created", "sales.threshold_reached"]);
    for (const e of result.events) expect(e.delivery).toEqual(["poll", "webhook"]);
    expect(result.events[0].payloadSchema.properties.customer_name.maxLength).toBe(80);
  });

  it("polls from now, sees a new order, and another company sees nothing with the same cursor", async () => {
    useToken(A.token);
    const start = await rpc("events/poll", { name: "order.created", cursor: null });
    expect(start.result.events).toEqual([]);
    await callTool("create_order", { customer_id: 1, order_date: "2026-10-02", items: [{ product_id: 1, quantity: 1 }] });

    const next = await rpc("events/poll", { name: "order.created", cursor: start.result.cursor });
    expect(next.result.events).toHaveLength(1);
    expect(next.result.events[0]).toMatchObject({ name: "order.created", data: { total: 9999 } });
    expect(next.result.events[0].eventId).toMatch(/^[0-9a-f-]{36}$/);

    useToken(B.token);
    const other = await rpc("events/poll", { name: "order.created", cursor: start.result.cursor });
    expect(other.result.events.map((e: { eventId: string }) => e.eventId)).not.toContain(next.result.events[0].eventId);
  });

  it("refuses a company in the arguments, an http URL, a private address and a bad secret", async () => {
    useToken(A.token);
    const withOrg = await rpc("events/poll", { name: "order.created", arguments: { orgId: B.orgId }, cursor: null });
    expect(withOrg.error).toBeDefined();
    // Step 16: only an admin may add a webhook, so the URL checks run as C, an admin.
    useToken(C.token);
    const sub = (url: string, secret = SECRET) => rpc("events/subscribe", { name: "order.created", delivery: { url, secret } });
    expect((await sub("http://hooks.example.com/x")).error.message).toMatch(/https/);
    expect((await sub("https://10.1.2.3/x")).error.message).toMatch(/private or local/);
    expect((await sub("https://[::ffff:127.0.0.1]/x")).error.message).toMatch(/private or local/);
    expect((await sub("https://hooks.example.com/x", "not-a-secret")).error.message).toMatch(/whsec_/);
  });

  // Step 16 (SECURITY.md R5): webhooks are admins only.
  it("refuses a member who tries to add a webhook, before looking at the URL", async () => {
    useToken(A.token); // A is a member of their company
    const res = await rpc("events/subscribe", { name: "order.created", delivery: { url: "https://hooks.example.com/m", secret: SECRET } });
    expect(res.error.message).toMatch(/only company admins/);
    // A member can still read events by polling.
    expect((await rpc("events/poll", { name: "order.created", cursor: null })).error).toBeUndefined();
  });
});

describe("webhook URL checks", () => {
  const resolveTo = (ips: string[]) => async () => ips;
  it.each([
    ["http://example.com/h", "https"],
    ["https://user:pw@example.com/h", "user name"],
    ["https://example.com:8443/h", "port"],
    ["https://localhost/h", "public host"],
    ["https://printer.local/h", "public host"],
    ["https://intranet/h", "public host"],
    ["https://169.254.169.254/latest", "private or local"],
    ["https://[fd00::1]/h", "private or local"],
  ])("refuses %s", async (url, why) => {
    const check = await checkWebhookUrl(url, resolveTo(["93.184.216.34"]));
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toContain(why);
  });

  it("refuses a public name that resolves to a private address, and accepts a public one", async () => {
    expect((await checkWebhookUrl("https://hooks.example.com/h", resolveTo(["93.184.216.34", "192.168.1.5"]))).ok).toBe(false);
    expect((await checkWebhookUrl("https://hooks.example.com/h", resolveTo(["93.184.216.34", "2606:2800:220:1::1"]))).ok).toBe(true);
    expect(isPublicIp("100.64.0.1")).toBe(false);
    expect(isPublicIp("64:ff9b::a00:1")).toBe(false); // NAT64 of 10.0.0.1
  });

  it("never follows a redirect", async () => {
    let seen: RequestInit | undefined;
    const fetcher: Fetcher = async (_url, init) => {
      seen = init;
      return new Response(null, { status: 302, headers: { location: "https://10.0.0.1/" } });
    };
    const out = await postSigned({ url: "https://hooks.example.com/h", secret: SECRET, webhookId: "msg_1", subscriptionId: "sub_1", body: "{}", fetcher });
    expect(seen?.redirect).toBe("manual");
    expect(out.kind).toBe("rejected");
  });

  it("verifies an endpoint only when it echoes the challenge", async () => {
    const echo: Fetcher = async (_u, init) => new Response(JSON.stringify({ challenge: JSON.parse(init.body as string).challenge }));
    const wrong: Fetcher = async () => new Response(JSON.stringify({ challenge: "nope" }));
    expect(await verifyEndpoint("https://hooks.example.com/h", SECRET, echo)).toBe(true);
    expect(await verifyEndpoint("https://hooks.example.com/h", SECRET, wrong)).toBe(false);
  });
});

describe("delivery through the queue consumer", () => {
  const publicDns = async () => ["93.184.216.34"];
  type Call = { url: string; headers: Record<string, string>; body: string };

  function recorder(status = 200): { fetcher: Fetcher; calls: Call[] } {
    const calls: Call[] = [];
    const fetcher: Fetcher = async (url, init) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: init.body as string });
      return new Response("ok", { status });
    };
    return { fetcher, calls };
  }

  // An order.created for C, written straight to the outbox (no queue send).
  async function cEvent(): Promise<string> {
    return forTenant({ orgId: C.orgId }, async (client) => {
      const saved = await saveOrder(client, C.orgId, order(C, { events: undefined }));
      if (!saved.ok) throw new Error("seed order failed");
      const [id] = await recordOrderEvents(client, envelopeOf(C), saved.order, { orderCreated: true });
      return id!;
    });
  }

  it("delivers once, signed, and ignores a duplicate delivery", async () => {
    const sub = await companyEvents(C).subscribe({ userId: C.userId, name: "order.created", url: "https://hooks.example.com/c", secret: SECRET, ttlMs: 3_600_000 });
    const eventId = await cEvent();
    const msg = { kind: "deliver", envelope: envelopeOf(C), eventId, subscriptionId: sub!.id };
    const { fetcher, calls } = recorder();

    expect(await processEventsMessage(msg, { fetcher, resolve: publicDns })).toBe("delivered");
    expect(await processEventsMessage(msg, { fetcher, resolve: publicDns })).toBe("already_delivered");
    expect(calls).toHaveLength(1);

    const sent = calls[0]!;
    expect(JSON.parse(sent.body)).toMatchObject({ eventId, name: "order.created", data: { customer_name: "Probe Imports Ltd" } });
    expect(sent.headers["x-mcp-subscription-id"]).toBe(sub!.id);
    // The signature checks out with the subscriber's secret.
    const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(SECRET.slice(6)), (ch) => ch.charCodeAt(0)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${sent.headers["webhook-id"]}.${sent.headers["webhook-timestamp"]}.${sent.body}`));
    expect(sent.headers["webhook-signature"]).toBe(`v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`);
  });

  it("never delivers one company's event to another company's subscriber", async () => {
    const cSub = await companyEvents(C).subscribe({ userId: C.userId, name: "order.created", url: "https://hooks.example.com/c2", secret: SECRET, ttlMs: 3_600_000 });
    const eventId = await cEvent();
    const { fetcher, calls } = recorder();
    // A message claiming company A with C's subscription: A's object has no such subscription.
    expect(await processEventsMessage({ kind: "deliver", envelope: envelopeOf(A), eventId, subscriptionId: cSub!.id }, { fetcher, resolve: publicDns })).toBe(
      "no_subscription",
    );
    // A subscription in A's object can't fetch C's event: RLS hides it.
    // (Step 16: made by an admin of A, because a member's subscription is now
    // dropped before the event is even read.)
    const aAdmin = await createTestUser("admin", A.orgId);
    const aSub = await companyEvents(A).subscribe({ userId: aAdmin.userId, name: "order.created", url: "https://hooks.example.com/a", secret: SECRET, ttlMs: 3_600_000 });
    expect(await processEventsMessage({ kind: "deliver", envelope: envelopeOf(A), eventId, subscriptionId: aSub!.id }, { fetcher, resolve: publicDns })).toBe(
      "unknown_event",
    );
    expect(calls).toHaveLength(0);
    await companyEvents(A).remove(aSub!.id);
  });

  it("stops delivering to a subscriber removed from the company", async () => {
    const sub = await companyEvents(C).subscribe({ userId: C2.userId, name: "order.created", url: "https://hooks.example.com/c3", secret: SECRET, ttlMs: 3_600_000 });
    const eventId = await cEvent();
    await removeMember(C2.userId, C.orgId);
    const { fetcher, calls } = recorder();
    expect(await processEventsMessage({ kind: "deliver", envelope: envelopeOf(C), eventId, subscriptionId: sub!.id }, { fetcher, resolve: publicDns })).toBe(
      "subscriber_removed",
    );
    expect(calls).toHaveLength(0);
    expect(await companyEvents(C).get(sub!.id)).toBeNull();
  });

  // Step 16: authority at run time. The subscriber was an admin when they
  // subscribed; they are demoted before the event is delivered.
  it("stops delivering to a subscriber demoted to member mid-run, and sends nothing", async () => {
    const admin = await createTestUser("admin", C.orgId);
    const sub = await companyEvents(C).subscribe({ userId: admin.userId, name: "order.created", url: "https://hooks.example.com/c5", secret: SECRET, ttlMs: 3_600_000 });
    const eventId = await cEvent();
    await setRole(admin.userId, C.orgId, "member");
    const { fetcher, calls } = recorder();
    expect(await processEventsMessage({ kind: "deliver", envelope: envelopeOf(C), eventId, subscriptionId: sub!.id }, { fetcher, resolve: publicDns })).toBe(
      "subscriber_not_admin",
    );
    expect(calls).toHaveLength(0);
    expect(await companyEvents(C).get(sub!.id)).toBeNull();
  });

  it("asks the queue to retry a 503 and drops a subscription answered with 410", async () => {
    const sub = await companyEvents(C).subscribe({ userId: C.userId, name: "order.created", url: "https://hooks.example.com/c4", secret: SECRET, ttlMs: 3_600_000 });
    const eventId = await cEvent();
    const msg = { kind: "deliver", envelope: envelopeOf(C), eventId, subscriptionId: sub!.id };
    expect(await processEventsMessage(msg, { fetcher: recorder(503).fetcher, resolve: publicDns })).toBe("retry");
    expect(await processEventsMessage(msg, { fetcher: recorder(410).fetcher, resolve: publicDns })).toBe("gone");
    expect(await companyEvents(C).get(sub!.id)).toBeNull();
  });
});
