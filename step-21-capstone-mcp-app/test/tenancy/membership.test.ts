import { exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../../src/auth/claims";
import { createTestUser, removeMember, setRole, signAccessToken } from "../auth";
import { callConfirmed, callTool, modernCall, useToken } from "../mcp";
import { ALPHA, BRAVO, type Companies, createCompanies, deleteCompaniesOf } from "./fixtures";

// Cross-tenant attacks through membership (step 7, prompt 7): a token for a
// company the user doesn't belong to, and access after removal or demotion.
// The company in a token is only a claim; the server re-checks the membership
// in D1 on every request, so each of these must be refused on the NEXT call,
// even though the token itself is still valid.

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

let nextId = 5000;

// Calls one tool with the given token and returns the raw HTTP response, so a
// refusal before any tool runs (a 403) can be checked as well as a tool result.
async function callAs(token: string, tool: string, args: Record<string, unknown> = {}): Promise<Response> {
  useToken(token);
  return exports.default.fetch(modernCall(tool, args, nextId++));
}

describe("switching to a company the user doesn't belong to", { timeout: 180_000 }, () => {
  it("refuses a signed token whose company claim is B, for A's admin: 403 before any tool runs", async () => {
    const { a, b } = both();
    const forged = await signAccessToken({ sub: a.admin.userId, [ORG_CLAIM]: b.orgId });

    for (const tool of ["list_orders", "list_my_companies", "get_company_settings", "list_company_members"]) {
      const res = await callAs(forged, tool);
      expect(res.status, tool).toBe(403);
      const body = await res.text();
      expect(body).toContain("no longer a member");
      for (const name of [BRAVO.customer, BRAVO.product, b.admin.userId]) expect(body).not.toContain(name);
    }
  });

  it("refuses B's member claiming A the same way, from the dedicated tier into the shared one", async () => {
    const { a, b } = both();
    const forged = await signAccessToken({ sub: b.member.userId, [ORG_CLAIM]: a.orgId });
    const res = await callAs(forged, "list_orders");
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain(ALPHA.customer);
  });

  it("list_my_companies shows only the caller's own companies, and cannot switch", async () => {
    const { a, b } = both();
    useToken(a.admin.token);
    // Step 16: a company in the arguments is now refused outright (strict
    // input schemas), rather than silently ignored.
    const withOrg = await callTool("list_my_companies", { org_id: b.orgId });
    expect(withOrg.isError).toBe(true);
    expect(JSON.stringify(withOrg)).not.toContain(b.orgId);
    const reply = await callTool("list_my_companies", {});
    expect(reply.isError).toBeFalsy();
    expect(reply.structuredContent.companies).toHaveLength(1);
    expect(reply.structuredContent.companies[0].current).toBe(true);
    expect(JSON.stringify(reply)).not.toContain(b.orgId);

    // The next call still speaks for A: nothing changed the token's company.
    const orders = await callTool("list_orders", {});
    expect(orders.structuredContent.orders.map((o: { customer: string }) => o.customer)).toEqual([ALPHA.customer]);
  });
});

describe("access after removal", { timeout: 180_000 }, () => {
  it("a member removed with remove_member is refused on their very next call", async () => {
    const { a } = both();
    const leaving = await createTestUser("member", a.orgId);
    expect((await callAs(leaving.token, "list_orders")).status).toBe(200);

    useToken(a.admin.token);
    const removed = await callConfirmed("remove_member", { email: `${leaving.userId}@example.com` });
    expect(removed.isError).toBeFalsy();

    // Same token, not expired: refused, because the membership is gone.
    const res = await callAs(leaving.token, "list_orders");
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain(ALPHA.customer);
  });

  it("a member of the dedicated company removed in the database is refused on their next call", async () => {
    const { b } = both();
    const leaving = await createTestUser("member", b.orgId);
    expect((await callAs(leaving.token, "get_company_settings")).status).toBe(200);

    await removeMember(leaving.userId, b.orgId);
    expect((await callAs(leaving.token, "get_company_settings")).status).toBe(403);
    expect((await callAs(leaving.token, "list_orders")).status).toBe(403);
  });

  it("B's admin can't remove A's member, and the answer is the same as for a stranger", async () => {
    const { a, b } = both();
    const staying = await createTestUser("member", a.orgId);

    useToken(b.admin.token);
    const theirs = await callConfirmed("remove_member", { email: `${staying.userId}@example.com` });
    const nobody = await callConfirmed("remove_member", { email: "stranger@tenancy-suite.example" });
    expect(theirs.isError).toBe(true);
    expect(theirs.content[0]!.text.replace(`${staying.userId}@example.com`, "<email>")).toBe(
      nobody.content[0]!.text.replace("stranger@tenancy-suite.example", "<email>"),
    );

    // And A's member still works.
    expect((await callAs(staying.token, "list_orders")).status).toBe(200);
  });
});

describe("access after demotion", { timeout: 180_000 }, () => {
  it("an enterprise admin demoted to member loses the admin tools on the next call, but keeps reading", async () => {
    const { b } = both();
    const admin = await createTestUser("admin", b.orgId);

    useToken(admin.token);
    expect((await callTool("list_company_members", {})).isError).toBeFalsy();

    await setRole(admin.userId, b.orgId, "member");

    for (const [tool, args] of [
      ["list_company_members", {}],
      ["update_company_settings", { currency: "GBP" }],
      ["invite_member", { email: "late@tenancy-suite.example" }],
      ["remove_member", { email: `${b.member.userId}@example.com` }],
    ] as const) {
      const reply = await callTool(tool, args);
      expect(reply.isError, tool).toBe(true);
      expect(reply.content[0]!.text, tool).toContain("403 Forbidden");
    }
    // A member may still read their own company's data.
    const orders = await callTool("list_orders", {});
    expect(orders.isError).toBeFalsy();
    expect(orders.structuredContent.orders.map((o: { customer: string }) => o.customer)).toEqual([BRAVO.customer]);
  });
});
