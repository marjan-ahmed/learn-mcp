import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ORG_CLAIM } from "../src/auth/claims";
import { createCheckout } from "../src/billing/checkout";
import { forTenant } from "../src/db/tenant";
import { createTestUser, signAccessToken, type TestUser } from "./auth";
import { callTool, modernCall, readReply, useToken, type Args } from "./mcp";
import { deleteRowsOf, requireDatabase, withOwner } from "./neon";
import { deliver, eventBody, fakeSafepay, pay, payGet, safepay, sign } from "./safepay";

// Step 20's billing tests, with Safepay in Stripe's place.

const made: TestUser[] = [];
async function student(): Promise<TestUser> {
  const user = await createTestUser();
  made.push(user);
  return user;
}
const as = async (user: TestUser) => useToken(await signAccessToken({ sub: user.userId, [ORG_CLAIM]: user.orgId, scope: "mcp:read mcp:write" }));
const planOf = async (user: TestUser) => {
  await as(user);
  return (await callTool("get_my_plan", {})).structuredContent;
};
const passes = (user: TestUser) => withOwner(async (c) => (await c.query("SELECT * FROM org_passes WHERE org_id = $1 ORDER BY starts_at", [user.orgId])).rows);
const DAY = 86_400_000;

// A checkout with one started payment, as the payment page makes them.
async function started(user: TestUser, plan: "monthly" | "tutor_seats" = "monthly", seats = 1, method = "card") {
  const checkout = await createCheckout(user, plan, seats);
  const res = await pay(checkout.id, { method });
  expect(res.status).toBe(200);
  const tracker = [...safepay.trackers.keys()].pop()!;
  return { id: checkout.id, tracker, body: (await res.json()) as { url: string | null; qr: string | null; expires_at: number | null } };
}
const settleAs = (tracker: string, state: string) => void (safepay.trackers.get(tracker)!.state = state);

beforeAll(requireDatabase);
beforeEach(() => {
  vi.restoreAllMocks();
  safepay.trackers.clear();
  safepay.calls = [];
  safepay.down = false;
  safepay.raastEnabled = true;
  fakeSafepay();
});
afterAll(async () => {
  vi.restoreAllMocks();
  await deleteRowsOf(made);
});

describe("the payment page", () => {
  it("starts a card payment at the server's price and saves it first", async () => {
    const user = await student();
    const { id, tracker, body } = await started(user);
    const url = new URL(body.url!);
    expect(url.origin + url.pathname).toBe("https://sandbox.api.getsafepay.com/embedded/");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ environment: "sandbox", tracker, source: "hosted", redirect_url: expect.stringContaining(`/pay/${id}`) });
    const create = safepay.calls[0]!;
    expect(create.body).toMatchObject({ intent: "CYBERSOURCE", amount: 49900, currency: "PKR", merchant_api_key: "sec_test-merchant" });
    expect(create.headers.get("x-sfpy-merchant-secret")).toBe("test-only-safepay-secret");
    // The secret goes to Safepay only, never to the browser.
    expect(JSON.stringify(body)).not.toContain("test-only-safepay-secret");
    const rows = await withOwner(async (c) => (await c.query("SELECT method, status, org_id FROM payments WHERE tracker = $1", [tracker])).rows);
    expect(rows).toEqual([{ method: "card", status: "open", org_id: user.orgId }]);
  });

  it("shows a Raast QR code drawn by Slate", async () => {
    const { tracker, body } = await started(await student(), "monthly", 1, "raast");
    expect(body.qr).toMatch(/^<svg /);
    expect(body.expires_at).toBeGreaterThan(Date.now());
    expect(safepay.trackers.get(tracker)!.intent).toBe("RAAST");
    const start = safepay.calls.at(-1)!;
    expect(start.body.payload.raast.kind).toBe("DYNAMIC_QR");
    expect(start.headers.get("authorization")).toBe("Bearer tbt-test");
  });

  it("sends a Raast request to a mobile number and keeps the number nowhere", async () => {
    const lines: string[] = [];
    for (const k of ["log", "warn", "error"] as const) vi.spyOn(console, k).mockImplementation((...a) => void lines.push(a.map(String).join(" ")));
    const user = await student();
    const { id } = await createCheckout(user, "monthly", 1);
    expect((await pay(id, { method: "raast_request", account: "+92 300 7654321" })).status).toBe(200);
    expect(safepay.calls.at(-1)!.body.payload.raast).toMatchObject({ kind: "RTP", payer: { identifier_kind: "RAAST_ID", identifier: "03007654321" } });
    const rows = await withOwner(async (c) => (await c.query("SELECT * FROM payments WHERE org_id = $1", [user.orgId])).rows);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify([rows, lines])).not.toContain("7654321");
    expect((await pay(id, { method: "raast_request", account: "12345" })).status).toBe(400);
  });

  it("refuses another site, a price from the browser and an unknown link", async () => {
    const { id } = await createCheckout(await student(), "monthly", 1);
    expect((await pay(id, { method: "card" }, "https://evil.example")).status).toBe(403);
    expect((await pay(id, { method: "card", amount: 1 })).status).toBe(400);
    expect((await pay(crypto.randomUUID(), { method: "card" })).status).toBe(404);
    expect((await payGet("not-an-id")).status).toBe(404);
    expect(safepay.calls).toEqual([]);
  });

  it("shows no name, email or account", async () => {
    const user = await student();
    const { id } = await createCheckout(user, "monthly", 1);
    const html = await (await payGet(id)).text();
    expect(html).toContain("Pay Rs 499");
    // The home page's order: the value, Free beside Monthly, then the price.
    const order = ["in 30 days</h1>", 'class="vs"', "About Rs&nbsp;17 a day", "There are no refunds", 'id="card"'].map((text) => html.indexOf(text));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // What they might fear, before any button that takes money.
    for (const fact of ["30-day pass", "does not renew by itself", "unless you pay again", "no refunds"]) expect(html.indexOf(fact)).toBeLessThan(html.indexOf('id="card"'));
    for (const fact of ["30-day pass", "does not renew by itself", "unless you pay again", "no refunds"]) expect(html).toContain(fact);
    expect(html).not.toContain(user.userId);
    const { email } = (await env.DB.prepare("SELECT email FROM user WHERE id = ?").bind(user.userId).first<{ email: string }>())!;
    expect(html).not.toContain(email);
  });

  it("saves nothing and says so when Safepay is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const user = await student();
    const { id } = await createCheckout(user, "monthly", 1);
    safepay.down = true;
    expect((await pay(id, { method: "card" })).status).toBe(503);
    expect(await withOwner(async (c) => (await c.query("SELECT 1 FROM payments WHERE org_id = $1", [user.orgId])).rowCount)).toBe(0);
  });

  it("says to use a card when Safepay hasn't switched Raast on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const user = await student();
    const { id } = await createCheckout(user, "monthly", 1);
    safepay.raastEnabled = false;
    try {
      const res = await pay(id, { method: "raast" });
      expect(res.status).toBe(503);
      expect(((await res.json()) as { message: string }).message).toContain("Pay by card");
      expect((await pay(id, { method: "card" })).status).toBe(200);
    } finally {
      safepay.raastEnabled = true;
    }
  });

  it("closes a link that is paid or an hour old", async () => {
    const user = await student();
    const { id, tracker } = await started(user);
    settleAs(tracker, "TRACKER_ENDED");
    expect(await (await payGet(`${id}/status`)).json()).toMatchObject({ paid: true });
    expect((await pay(id, { method: "card" })).status).toBe(410);
    const old = await createCheckout(user, "monthly", 1);
    await withOwner((c) => c.query("UPDATE checkouts SET expires_at = now() - interval '1 minute' WHERE checkout_id = $1", [old.id]));
    expect((await pay(old.id, { method: "card" })).status).toBe(410);
  });
});

describe("the webhook", () => {
  it("refuses a missing, wrong or altered signature, and a GET", async () => {
    const user = await student();
    const { tracker } = await started(user);
    settleAs(tracker, "TRACKER_ENDED");
    const body = eventBody(tracker);
    expect((await deliver(body, null)).status).toBe(400);
    expect((await deliver(body, "00".repeat(64))).status).toBe(400);
    expect((await deliver(body, await sign(body, "another secret"))).status).toBe(400);
    // The same JSON with one more space: the raw bytes are what is signed.
    expect((await deliver(body.replace(",", ", "), await sign(body))).status).toBe(400);
    expect((await exports.default.fetch(new Request("http://localhost:8787/billing/safepay/webhook"))).status).toBe(405);
    expect(await passes(user)).toEqual([]);
  });

  it("adds 30 days once, however often and however many at once it is sent", async () => {
    const user = await student();
    const { tracker } = await started(user);
    settleAs(tracker, "TRACKER_ENDED");
    const body = eventBody(tracker);
    const outcomes = await Promise.all([1, 2, 3].map(async () => ((await (await deliver(body)).json()) as { outcome: string }).outcome));
    expect(outcomes.sort()).toEqual(["applied", "duplicate", "duplicate"]);
    // Another event about the same payment adds nothing either.
    expect(await (await deliver(eventBody(tracker))).json()).toMatchObject({ outcome: "already_settled" });
    const [pass, ...more] = await passes(user);
    expect(more).toEqual([]);
    expect(pass.ends_at - pass.starts_at).toBe(30 * DAY);
    expect(await planOf(user)).toMatchObject({ plan: "monthly", all_chapters: true, calls_today: { limit: 100 } });
  });

  it("believes Safepay's own answer and not the event", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const user = await student();
    const { tracker } = await started(user);
    // Signed and says paid, but Safepay doesn't agree: ask for it again later.
    const body = eventBody(tracker, "payment.succeeded", "evt_early-" + tracker, { state: "TRACKER_ENDED", amount: 49900 });
    expect((await deliver(body)).status).toBe(500);
    expect(await passes(user)).toEqual([]);
    // The same event, sent again once Safepay shows the payment, counts.
    settleAs(tracker, "TRACKER_ENDED");
    expect(await (await deliver(body)).json()).toMatchObject({ outcome: "applied" });
  });

  it("gives nothing for a wrong amount, currency, merchant or environment", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const user = await student();
    for (const [change, status] of [[{ amount: 100 }, 200], [{ currency: "USD" }, 500], [{ client: "sec_someone-else" }, 500], [{ environment: "production" }, 500]] as const) {
      const { tracker } = await started(user);
      Object.assign(safepay.trackers.get(tracker)!, { state: "TRACKER_ENDED", ...change });
      expect((await deliver(eventBody(tracker))).status, JSON.stringify(change)).toBe(status);
    }
    expect(await passes(user)).toEqual([]);
  });

  it("takes the student from our record, never from the event", async () => {
    const [payer, other] = [await student(), await student()];
    const { tracker } = await started(payer);
    settleAs(tracker, "TRACKER_ENDED");
    await deliver(eventBody(tracker, "payment.succeeded", undefined, { metadata: { org_id: other.orgId, order_id: "x" } }));
    expect(await passes(payer)).toHaveLength(1);
    expect(await passes(other)).toEqual([]);
    expect(await (await deliver(eventBody("track_unknown"))).json()).toEqual({ received: true, outcome: "ignored" });
  });

  it("adds a second month after the first, and a refund ends what it paid for", async () => {
    const user = await student();
    const [first, second] = [await started(user), await started(user)];
    for (const { tracker } of [first, second]) {
      settleAs(tracker, "TRACKER_ENDED");
      await deliver(eventBody(tracker));
    }
    const [a, b] = await passes(user);
    expect(b.starts_at).toEqual(a.ends_at);
    for (const { tracker } of [first, second]) {
      settleAs(tracker, "TRACKER_REFUNDED");
      expect(await (await deliver(eventBody(tracker, "payment.refunded"))).json()).toMatchObject({ outcome: "refunded" });
    }
    expect(await planOf(user)).toMatchObject({ plan: "free", paid_until: null });
    // A late "paid" can't bring it back.
    settleAs(first.tracker, "TRACKER_ENDED");
    expect(await (await deliver(eventBody(first.tracker))).json()).toMatchObject({ outcome: "already_settled" });
  });
});

describe("without a webhook", () => {
  it("get_my_plan finds the payment by asking Safepay", async () => {
    const user = await student();
    const { tracker } = await started(user, "monthly", 1, "raast");
    expect(await planOf(user)).toMatchObject({ plan: "free" });
    settleAs(tracker, "TRACKER_ENDED");
    expect(await planOf(user)).toMatchObject({ plan: "monthly" });
    // And the late webhook adds no second month.
    expect(await (await deliver(eventBody(tracker))).json()).toMatchObject({ outcome: "already_settled" });
    expect(await passes(user)).toHaveLength(1);
  });

  it("tells the page when a Raast request was refused", async () => {
    const { id, tracker } = await started(await student(), "monthly", 1, "raast");
    safepay.trackers.get(tracker)!.raast = "REJECTED";
    expect(await (await payGet(`${id}/status`)).json()).toEqual({ paid: false, failed: true });
  });
});

describe("tutor seats", () => {
  // A tutor who has paid for two seats.
  async function soldSeats() {
    const tutor = await student();
    const { tracker } = await started(tutor, "tutor_seats", 2);
    settleAs(tracker, "TRACKER_ENDED");
    await deliver(eventBody(tracker));
    const codes = await withOwner(async (c) => (await c.query<{ code: string }>("SELECT code FROM seats WHERE org_id = $1", [tutor.orgId])).rows.map((r) => r.code));
    return { tutor, tracker, codes };
  }
  const redeem = async (user: TestUser, code: string) => {
    await as(user);
    return callTool("redeem_seat_code", { code });
  };

  it("cost Rs 499 each and leave the tutor's own plan alone", async () => {
    const { tutor, tracker, codes } = await soldSeats();
    expect(safepay.trackers.get(tracker)!.amount).toBe(99800);
    const plan = await planOf(tutor);
    expect(plan.plan).toBe("free");
    expect(plan.seats.map((s: { code: string }) => s.code).sort()).toEqual([...codes].sort());
  });

  it("work once each, for students the tutor can't see", async () => {
    const [{ tutor, codes }, one, two] = [await soldSeats(), await student(), await student()];
    const code = codes[0]!;
    expect((await redeem(one, `${code.slice(0, 6)}-${code.slice(6).toLowerCase()}`)).isError).toBeFalsy();
    expect(await planOf(one)).toMatchObject({ plan: "tutor_seats", calls_today: { limit: 100 }, seats: [] });
    expect((await redeem(two, code)).isError).toBe(true);
    expect((await redeem(two, "000000000000")).isError).toBe(true);
    expect(await passes(two)).toEqual([]);
    const seen = JSON.stringify(await planOf(tutor));
    expect(seen).toContain('"used"');
    expect(seen).not.toContain(one.userId);
  });

  it("end when the payment is refunded, used or not", async () => {
    const [{ tracker, codes }, one] = [await soldSeats(), await student()];
    await redeem(one, codes[0]!);
    settleAs(tracker, "TRACKER_REFUNDED");
    await deliver(eventBody(tracker, "payment.refunded"));
    expect(await planOf(one)).toMatchObject({ plan: "free" });
    expect((await redeem(one, codes[1]!)).isError).toBe(true);
  });
});

describe("upgrade_plan", () => {
  const call = async (args: Args, elicitation?: object, extra: object = {}) => {
    const request = modernCall("upgrade_plan", args, 1);
    const body = (await request.json()) as any;
    Object.assign(body.params, extra);
    if (elicitation) body.params._meta["io.modelcontextprotocol/clientCapabilities"] = { elicitation };
    return (await readReply(await exports.default.fetch(new Request(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(body) })))) as any;
  };
  const tester = async (user: TestUser) => {
    const row = await env.DB.prepare("SELECT email FROM user WHERE id = ?").bind(user.userId).first<{ email: string }>();
    (env as { SAFEPAY_TESTERS: string }).SAFEPAY_TESTERS = `someone@example.com, ${row!.email.toUpperCase()}`;
    await as(user);
  };

  it("in the sandbox, is open to every account while the demo switch is on", async () => {
    await as(await student());
    const { result } = await call({ plan: "monthly" });
    expect(result.structuredContent).toMatchObject({ status: "awaiting_payment" });
  });

  it("gives a plain link and says the plan has not changed", async () => {
    const user = await student();
    await tester(user);
    const { result } = await call({ plan: "tutor_seats", seats: 3 });
    expect(result.structuredContent).toMatchObject({ status: "awaiting_payment", seats: 3, amount_rupees: 1497, url: expect.stringMatching(/^http:\/\/localhost:8787\/pay\//) });
    expect(result.content[0].text).toMatch(/has NOT changed yet/);
    expect(await planOf(user)).toMatchObject({ plan: "free" });
  });

  it("opens the page through a URL question, and reports paid only when Safepay does", async () => {
    const user = await student();
    await tester(user);
    const URL_CLIENT = { url: {} };
    const first = await call({ plan: "monthly" }, URL_CLIENT);
    const ask = first.result.inputRequests.pay;
    expect(ask.params).toMatchObject({ mode: "url" });
    expect(ask.params.requestedSchema).toBeUndefined();
    const retry = (action: string, args: Args = { plan: "monthly" }) => call(args, URL_CLIENT, { requestState: first.result.requestState, inputResponses: { pay: { action } } });

    expect((await retry("decline")).result.structuredContent).toMatchObject({ status: "declined" });
    expect((await retry("accept")).result.structuredContent).toMatchObject({ status: "page_opened" });
    expect((await retry("accept", { plan: "tutor_seats" })).result.isError).toBe(true);

    const id = ask.params.url.split("/pay/")[1];
    await pay(id, { method: "card" });
    settleAs([...safepay.trackers.keys()].pop()!, "TRACKER_ENDED");
    expect((await retry("accept")).result.structuredContent).toMatchObject({ status: "paid" });

    // Sealed to this student.
    await as(await student());
    expect((await retry("accept")).error).toMatchObject({ code: -32602 });
  });
});

describe("what the server's own database role may do", () => {
  it("can't edit a plan, a pass, a price or an event, or see another student's", async () => {
    const [ann, ben] = [await student(), await student()];
    const { tracker } = await started(ann);
    for (const sql of [
      "UPDATE plans SET price_paisa = 1",
      "UPDATE org_passes SET ends_at = now() + interval '9 years'",
      "UPDATE checkouts SET amount_paisa = 1",
      "DELETE FROM payment_events",
      "DELETE FROM org_passes",
    ]) {
      await expect(forTenant(ann, (c) => c.query(sql)), sql).rejects.toMatchObject({ code: "42501" });
    }
    await expect(forTenant(ben, (c) => c.query("SELECT undo_payment($1)", [tracker]))).rejects.toThrow();
    await expect(forTenant(ben, (c) => c.query("SELECT add_pass($1, 'monthly', 'manual', 'x')", [ann.orgId]))).rejects.toMatchObject({ code: "42501" });
    for (const table of ["checkouts", "payments", "payment_events", "org_passes", "seats"]) {
      expect((await forTenant(ben, (c) => c.query(`SELECT 1 FROM ${table} WHERE org_id = $1`, [ann.orgId]))).rowCount, table).toBe(0);
    }
  });
});
