import { runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIRM_INPUT_KEY } from "../src/confirm";
import { companyUsage, type CompanyUsage } from "../src/billing/usage";
import { companyObjectName } from "../src/tenant";
import { createTestUser, type TestUser } from "./auth";
import { authHeader, callTool, confirmationOf, readReply, useToken, type Args } from "./mcp";
import { deleteCompanies, grantPlan, requireDatabase, withOwner } from "./neon";

// Step 20, prompt 4: the plan check at the start of every tool call, the
// company's usage counter, the upgrade from the chat and the confirmation
// before a big report or import. Neon is real; Stripe is a stand-in at the
// network edge, as in test/billing.test.ts.

const run = crypto.randomUUID().slice(0, 8);
let A: TestUser; // Free, with an admin
let memberOfA: TestUser;
let B: TestUser; // Free, a different company
let P: TestUser; // Pro
// Companies a test made for itself, cleaned up at the end.
const extra: string[] = [];
async function freshFree(): Promise<TestUser> {
  const user = await createTestUser("admin", undefined, "free");
  extra.push(user.orgId);
  return user;
}

let sessions = 0;
let stripeCalls: string[] = [];

beforeAll(async () => {
  requireDatabase();
  A = await createTestUser("admin", undefined, "free");
  memberOfA = await createTestUser("member", A.orgId);
  B = await createTestUser("admin", undefined, "free");
  P = await createTestUser("admin", undefined, "pro");
  // The paid plans need a Stripe price to make a link; stand-ins if setup hasn't run (as in CI).
  await withOwner((o) => o.query("UPDATE plans SET stripe_price_id = 'price_vitest_' || plan WHERE price_cents > 0 AND stripe_price_id IS NULL"));
});

afterAll(async () => {
  await deleteCompanies([A.orgId, B.orgId, P.orgId, ...extra]);
  await withOwner((o) => o.query("UPDATE plans SET stripe_price_id = NULL WHERE stripe_price_id LIKE 'price_vitest_%'"));
});

beforeEach(() => {
  stripeCalls = [];
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input as RequestInfo, init as RequestInit);
    const url = new URL(request.url);
    if (url.hostname !== "api.stripe.com") return realFetch(request);
    stripeCalls.push(`${request.method} ${url.pathname}`);
    if (url.pathname === "/v1/checkout/sessions") {
      const id = `cs_test_${run}_${++sessions}`;
      return Response.json({ id, object: "checkout.session", url: `https://checkout.stripe.com/c/pay/${id}`, expires_at: Math.floor(Date.now() / 1000) + 3600 });
    }
    if (url.pathname.endsWith("/expire")) return Response.json({ id: "cs", object: "checkout.session", status: "expired" });
    return Response.json({ error: { type: "invalid_request_error", message: "unexpected" } }, { status: 400 });
  });
});
afterEach(() => vi.restoreAllMocks());

const tenantOf = (u: TestUser) => ({ orgId: u.orgId });

// What the month's counts are, read from the company's own object.
async function used(u: TestUser) {
  return runInDurableObject(companyUsage(tenantOf(u)), (o: CompanyUsage) => o.peek().usage);
}
// Counts calls as if they had been made, with the Free plan's limits.
async function useUp(u: TestUser, calls: number, limits = { calls: 200, reports: 0, importRows: 0 }) {
  await runInDurableObject(companyUsage(tenantOf(u)), (o: CompanyUsage) => o.spend({ calls }, limits));
}

async function as(u: TestUser, tool: string, args: Args = {}) {
  useToken(u.token);
  return callTool(tool, args);
}

let nextId = 70_000;
// A tools/call from a client with the given capabilities, and optional retry fields.
async function call(tool: string, args: Args, caps: Record<string, unknown>, retry: { requestState?: string; inputResponses?: Record<string, unknown> } = {}) {
  const params: Record<string, unknown> = {
    name: tool,
    arguments: args,
    ...retry,
    _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": caps,
      "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1" },
    },
  };
  const req = new Request("https://example.com/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...authHeader(), "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": tool },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params }),
  });
  return readReply(await exports.default.fetch(req)) as Promise<{ result?: any; error?: any }>;
}

describe("counting", () => {
  it("names the counter org:<orgId>, and counts every call of the company's people together", async () => {
    expect(companyObjectName({ orgId: "org_x" })).toBe("org:org_x");
    const before = (await used(A)).calls;
    await as(A, "list_my_companies");
    await as(memberOfA, "list_my_companies");
    expect((await used(A)).calls).toBe(before + 2);
    // Another company's counter is another object.
    expect((await used(B)).calls).toBe(0);
  });

  it("doesn't count get_my_plan, and shows the count", async () => {
    const before = (await used(A)).calls;
    const result = await as(A, "get_my_plan");
    expect(result.isError).toBeFalsy();
    expect(await used(A)).toMatchObject({ calls: before });
    expect(result.structuredContent).toMatchObject({
      plan: "free",
      plan_name: "Free",
      metered: true,
      can_upgrade: true,
      next_plan: { plan: "pro" },
      allowances: [
        { kind: "calls", used: before, limit: 200 },
        { kind: "reports", used: 0, limit: 0 },
        { kind: "importRows", used: 0, limit: 0 },
      ],
    });
    // A member sees the same numbers but can't upgrade.
    expect((await as(memberOfA, "get_my_plan")).structuredContent).toMatchObject({ can_upgrade: false });
  });

  it("takes the last unit once when two calls arrive together", async () => {
    const counter = companyUsage(tenantOf(B));
    const limits = { calls: 5, reports: 0, importRows: 0 };
    const results = await Promise.all(Array.from({ length: 12 }, () => counter.spend({ calls: 1 }, limits)));
    expect(results.filter((r) => r.ok)).toHaveLength(5);
    expect((await used(B)).calls).toBe(5);
    await runInDurableObject(counter, (o: CompanyUsage) => o.refund("calls", 5));
  });
});

describe("at the limit", () => {
  it("refuses with a clear message and one Stripe link that opens outside the chat", async () => {
    await useUp(A, 200 - (await used(A)).calls);
    const refused = await as(A, "list_my_companies");
    expect(refused.isError).toBe(true);
    const text = refused.content[0]!.text;
    expect(text).toMatch(/^Nothing was done: your company has used all 200 tool calls its Free plan includes this month\./);
    expect(text).toMatch(/starts again on 1 [A-Z][a-z]+ \d{4}/);
    expect(text).toMatch(/upgrade to Pro \(\$29 a month: 5,000 tool calls, 20 reports, 20,000 imported rows\)/);
    const link = /https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_\w+/.exec(text)?.[0];
    expect(link).toBeDefined();
    expect(text).toMatch(/get_my_plan and upgrade_plan still work/);
    // The refused call wasn't counted.
    expect((await used(A)).calls).toBe(200);

    // Another refusal shows the same link, and makes no second Stripe session.
    const sessionsBefore = stripeCalls.filter((c) => c === "POST /v1/checkout/sessions").length;
    const again = await as(A, "list_orders", {});
    expect(again.content[0]!.text).toContain(link!);
    expect(stripeCalls.filter((c) => c === "POST /v1/checkout/sessions").length).toBe(sessionsBefore);
  });

  it("tells a member to ask an admin, with no link and no Stripe call", async () => {
    stripeCalls = [];
    const refused = await as(memberOfA, "list_my_companies");
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/ask a company admin to upgrade to Pro/);
    expect(refused.content[0]!.text).not.toContain("checkout.stripe.com");
    expect(stripeCalls).toEqual([]);
  });

  it("still lets the company see its plan and ask to upgrade", async () => {
    expect((await as(A, "get_my_plan")).isError).toBeFalsy();
    const up = await as(A, "upgrade_plan", { plan: "pro" });
    expect(up.isError, JSON.stringify(up)).toBeFalsy();
    expect(up.structuredContent).toMatchObject({ status: "awaiting_payment" });
  });

  it("applies the new plan from the next call, once the webhook has written it", async () => {
    await grantPlan(A.orgId, "pro");
    const ok = await as(A, "list_my_companies");
    expect(ok.isError, JSON.stringify(ok)).toBeFalsy();
    expect((await as(A, "get_my_plan")).structuredContent).toMatchObject({ plan: "pro", next_plan: { plan: "team" }, allowances: [{ kind: "calls", limit: 5000 }, { limit: 20 }, { limit: 20000 }] });
  });
});

describe("what Free doesn't include", () => {
  it("refuses a report and an import before they start", async () => {
    const report = await as(B, "start_sales_report", { year: 2026 });
    expect(report.isError).toBe(true);
    expect(report.content[0]!.text).toMatch(/Free plan includes 0 yearly sales reports a month, and 0 have been used/);
    expect(report.content[0]!.text).toContain("checkout.stripe.com");
    // The refused report wasn't counted as a call either.
    expect((await used(B)).calls).toBe(0);

    const csv = "order_ref,order_date,customer_id,product_id,quantity\nU-1,2026-11-02,1,1,1";
    const imported = await as(B, "bulk_import_orders", { csv });
    expect(imported.isError).toBe(true);
    expect(imported.content[0]!.text).toMatch(/Nothing was imported: this import has 1 rows, but your Free plan has room for 0 more imported rows/);
  });
});

describe("asking before a big share of the month", () => {
  it("asks how much a report uses, and counts it only when it really starts", async () => {
    // On Pro one report is 1 of 20: 5% of the month, the line where we ask.
    const reportsBefore = (await used(P)).reports;
    const first = await as(P, "start_sales_report", { year: 2026 });
    expect(first.isError).toBe(true);
    const ask = confirmationOf(first)!;
    expect(first.content[0]!.text).toMatch(/uses 1 of your company's 20 yearly sales reports a month on the Pro plan \(5% of the month\), and leaves 19/);
    expect(ask.word).toBe("2026");
    expect((await used(P)).reports).toBe(reportsBefore);

    const started = await as(P, "start_sales_report", { year: 2026, confirmation_token: ask.token, confirm_text: ask.word });
    expect(started.isError, JSON.stringify(started)).toBeFalsy();
    expect((await used(P)).reports).toBe(reportsBefore + 1);

    // The same year again: if the first run is still going, no new report is
    // started and nothing is counted; if it already finished, a new one is.
    const again = await as(P, "start_sales_report", { year: 2026 });
    const second = confirmationOf(again);
    const done = second ? await as(P, "start_sales_report", { year: 2026, confirmation_token: second.token, confirm_text: second.word }) : again;
    expect(done.isError, JSON.stringify(done)).toBeFalsy();
    expect((await used(P)).reports).toBe(reportsBefore + 1 + (done.structuredContent.already_running ? 0 : 1));
  });

  it("asks a form to a client that can show one, and the answer is checked", async () => {
    const reportsBefore = (await used(P)).reports;
    const reply = await call("generate_sales_report", { year: 2025 }, { elicitation: { form: {} } });
    expect(reply.result.resultType).toBe("input_required");
    const form = reply.result.inputRequests[CONFIRM_INPUT_KEY];
    expect(form.params.message).toMatch(/uses 1 of your company's 20 yearly sales reports/);
    const wrong = await call("generate_sales_report", { year: 2025 }, { elicitation: { form: {} } }, { requestState: reply.result.requestState, inputResponses: { [CONFIRM_INPUT_KEY]: { action: "accept", content: { confirm_text: "nope" } } } });
    expect(wrong.result.isError).toBe(true);
    expect(wrong.result.content[0].text).toMatch(/Nothing was changed/);
    expect((await used(P)).reports).toBe(reportsBefore);
  });

  it("refuses an import bigger than what is left, before asking anything", async () => {
    await runInDurableObject(companyUsage(tenantOf(P)), (o: CompanyUsage) => o.spend({ importRows: 19_999 }, { calls: 5000, reports: 20, importRows: 20_000 }));
    const csv = "order_ref,order_date,customer_id,product_id,quantity\nU-1,2026-11-02,1,1,1\nU-2,2026-11-02,1,1,1";
    const refused = await as(P, "bulk_import_orders", { csv });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/this import has 2 rows, but your Pro plan has room for 1 more imported rows this month \(19,999 of 20,000 used\)/);
    expect(confirmationOf(refused)).toBeUndefined();
    expect((await used(P)).importRows).toBe(19_999);
  });
});

describe("upgrading from the chat", () => {
  const URL_CLIENT = { elicitation: { url: {} } };

  it("opens Stripe's page through a URL-mode question, never a form", async () => {
    useToken((await freshFree()).token);
    const first = await call("upgrade_plan", { plan: "team" }, URL_CLIENT);
    expect(first.result.resultType).toBe("input_required");
    const ask = first.result.inputRequests.pay;
    expect(ask.method).toBe("elicitation/create");
    expect(ask.params.mode).toBe("url");
    expect(ask.params.url).toMatch(/^https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_/);
    // A page to open, never a form: no schema of fields to fill in at all.
    expect(ask.params.requestedSchema).toBeUndefined();
    expect(Object.keys(ask.params).sort()).toEqual(["message", "mode", "url"]);
    expect(typeof first.result.requestState).toBe("string");
  });

  it("says the plan has NOT changed when the page was opened", async () => {
    const U = await freshFree();
    useToken(U.token);
    const first = await call("upgrade_plan", { plan: "team" }, URL_CLIENT);
    stripeCalls = [];
    const opened = await call("upgrade_plan", { plan: "team" }, URL_CLIENT, { requestState: first.result.requestState, inputResponses: { pay: { action: "accept" } } });
    expect(opened.result.structuredContent).toMatchObject({ status: "page_opened", url: null });
    expect(opened.result.content[0].text).toMatch(/has NOT changed yet/);
    // The retry made no new link: that would close the page being paid on.
    expect(stripeCalls).toEqual([]);
    // And the plan is still Free, because only Stripe's webhook changes it.
    expect((await as(U, "get_my_plan")).structuredContent).toMatchObject({ plan: "free" });
  });

  it("reports a change only after the webhook wrote it", async () => {
    const U = await freshFree();
    useToken(U.token);
    const first = await call("upgrade_plan", { plan: "team" }, URL_CLIENT);
    await grantPlan(U.orgId, "team");
    const after = await call("upgrade_plan", { plan: "team" }, URL_CLIENT, { requestState: first.result.requestState, inputResponses: { pay: { action: "accept" } } });
    expect(after.result.structuredContent).toMatchObject({ status: "plan_changed" });
    expect(after.result.content[0].text).toMatch(/Stripe has confirmed/);
  });

  it("accepts a decline without changing anything", async () => {
    const U = await freshFree();
    useToken(U.token);
    const first = await call("upgrade_plan", { plan: "team" }, URL_CLIENT);
    const declined = await call("upgrade_plan", { plan: "team" }, URL_CLIENT, { requestState: first.result.requestState, inputResponses: { pay: { action: "decline" } } });
    expect(declined.result.structuredContent).toMatchObject({ status: "declined" });
    expect((await as(U, "get_my_plan")).structuredContent).toMatchObject({ plan: "free" });
  });

  it("refuses a state from another plan, another user or a made-up one", async () => {
    const U = await freshFree();
    useToken(U.token);
    const first = await call("upgrade_plan", { plan: "team" }, URL_CLIENT);
    const accepted = { pay: { action: "accept" } };
    // Same state, different plan: not what was offered.
    const otherPlan = await call("upgrade_plan", { plan: "pro" }, URL_CLIENT, { requestState: first.result.requestState, inputResponses: accepted });
    expect(otherPlan.result.isError).toBe(true);
    // Another company's admin can't use it (bound to company and user).
    useToken(B.token);
    const stolen = await call("upgrade_plan", { plan: "team" }, URL_CLIENT, { requestState: first.result.requestState, inputResponses: accepted });
    expect(stolen.error).toMatchObject({ code: -32602 });
    const garbage = await call("upgrade_plan", { plan: "team" }, URL_CLIENT, { requestState: "not-a-state", inputResponses: accepted });
    expect(garbage.error).toMatchObject({ code: -32602 });
  });

  it("gives a client without URL support the plain link", async () => {
    useToken((await freshFree()).token);
    const plain = await call("upgrade_plan", { plan: "team" }, {});
    expect(plain.result.resultType).not.toBe("input_required");
    expect(plain.result.structuredContent).toMatchObject({ status: "awaiting_payment" });
    expect(plain.result.structuredContent.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    // A client that can only show forms gets the link too, not a form for a card.
    const formOnly = await call("upgrade_plan", { plan: "team" }, { elicitation: { form: {} } });
    expect(formOnly.result.structuredContent.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
  });
});
