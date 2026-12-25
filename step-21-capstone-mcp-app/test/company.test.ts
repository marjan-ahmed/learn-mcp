import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getAuth } from "../src/auth";
import { DEFAULT_SETTINGS } from "../src/settings";
import { createTestUser, type TestUser } from "./auth";
import { callConfirmed, callTool, modernCall, useToken } from "./mcp";
import { deleteCompanies, enterpriseConfigured, requireDatabase, withEnterpriseOwner, withOwner } from "./neon";

// Company settings, the company list and the invitation tools.
//
// Settings live in Neon under RLS and are cached in KV; invitations and
// memberships live in D1 through Better Auth's adapter. The accept page is the
// one place that uses a real browser session, so it is tested with the same
// sign-up endpoint the sign-in page calls.

const ORIGIN = env.BETTER_AUTH_URL;
const extraOrgs: string[] = [];

let A: TestUser;
let B: TestUser;

beforeAll(async () => {
  requireDatabase();
  A = await createTestUser("admin");
  B = await createTestUser("member");
  await deleteCompanies([A.orgId, B.orgId]);
});

afterAll(async () => {
  await deleteCompanies([A.orgId, B.orgId]);
  if (extraOrgs.length > 0) await deleteCompanies(extraOrgs);
});

function settingsKey(orgId: string): string {
  return `org:${orgId}:settings`;
}

async function companyName(orgId: string): Promise<string> {
  const row = await env.DB.prepare("SELECT name FROM organization WHERE id = ?").bind(orgId).first<{ name: string }>();
  return row!.name;
}

// A second company for an existing user, created directly in D1 (the tools
// never create companies).
async function addCompany(userId: string, role: "admin" | "member" = "member"): Promise<string> {
  const n = crypto.randomUUID().slice(0, 8);
  const orgId = `org_extra_${n}`;
  const now = new Date().toISOString();
  extraOrgs.push(orgId);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)").bind(
      orgId,
      `Extra Company ${n}`,
      `extra-${n}`,
      now,
    ),
    env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)").bind(
      `mem_extra_${n}`,
      orgId,
      userId,
      role,
      now,
    ),
  ]);
  return orgId;
}

async function inviteByTool(admin: TestUser, email: string, role: "admin" | "member" = "member") {
  useToken(admin.token);
  return callTool("invite_member", { email, role });
}

// Signs a real Better Auth user up, without the browser, and returns the
// session cookie the accept page needs.
async function signUp(email: string, name = "Invitee"): Promise<{ userId: string; cookie: string }> {
  const { headers, response } = await getAuth().api.signUpEmail({
    returnHeaders: true,
    body: { email, password: "correct-horse-battery", name },
  });
  return {
    userId: response.user.id,
    cookie: headers
      .getSetCookie()
      .map((line) => line.split(";")[0]!)
      .join("; "),
  };
}

async function verifyEmail(userId: string): Promise<void> {
  await env.DB.prepare(`UPDATE "user" SET emailVerified = 1 WHERE id = ?`).bind(userId).run();
}

function getPage(path: string, cookie?: string): Promise<Response> {
  return exports.default.fetch(
    new Request(`${ORIGIN}${path}`, {
      headers: cookie ? { cookie } : {},
      redirect: "manual",
    }),
  );
}

describe("company settings", () => {
  it("returns the defaults when the company has no row, and caches them under the company's key", async () => {
    useToken(A.token);
    const result = await callTool("get_company_settings", {});
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    expect(result.structuredContent).toEqual(DEFAULT_SETTINGS);
    expect(result.content[0]!.text).toContain("currency USD");

    // The cache key starts with the company, and holds exactly what the tool
    // returned. A different company's key does not exist.
    const cached = await env.SETTINGS.get(settingsKey(A.orgId));
    expect(JSON.parse(cached!)).toEqual(DEFAULT_SETTINGS);
    expect(await env.SETTINGS.get(settingsKey(B.orgId))).toBeNull();
  });

  it("lets an admin change one field, keeps the others, and clears the cached copy", async () => {
    useToken(A.token);
    const updated = await callTool("update_company_settings", { currency: "PKR", sales_threshold: 50000 });
    expect(updated.isError, updated.content[0]?.text).toBeFalsy();
    expect(updated.structuredContent).toEqual({ currency: "PKR", fiscal_year_start_month: 1, sales_threshold: 50000, monthly_sales_threshold: 0 });
    // The old cached value is gone, so the next get must read Neon.
    expect(await env.SETTINGS.get(settingsKey(A.orgId))).toBeNull();

    const read = await callTool("get_company_settings", {});
    expect(read.structuredContent).toEqual(updated.structuredContent);

    // The row is in the shared database, under the company.
    const row = await withOwner(async (owner) => {
      const { rows } = await owner.query("SELECT currency, fiscal_year_start_month, sales_threshold::float8 AS sales_threshold FROM company_settings WHERE org_id = $1", [A.orgId]);
      return rows[0];
    });
    expect(row).toEqual({ currency: "PKR", fiscal_year_start_month: 1, sales_threshold: 50000 });
  });

  it("keeps each company's settings to itself, and refuses a member's change with a 403", async () => {
    useToken(B.token);
    const before = await callTool("get_company_settings", {});
    expect(before.structuredContent).toEqual(DEFAULT_SETTINGS);

    const refused = await callTool("update_company_settings", { currency: "EUR" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("403 Forbidden");

    // B's failed change left A's values alone, and B still has the defaults.
    useToken(A.token);
    expect((await callTool("get_company_settings", {})).structuredContent).toMatchObject({ currency: "PKR" });
    useToken(B.token);
    expect((await callTool("get_company_settings", {})).structuredContent).toEqual(DEFAULT_SETTINGS);
  });

  it("requires at least one field to change", async () => {
    useToken(A.token);
    const result = await callTool("update_company_settings", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("at least one");
  });

  it("stores an enterprise company's settings in its own database", async (ctx) => {
    if (!enterpriseConfigured()) ctx.skip("No enterprise database configured.");
    const C = await createTestUser("admin");
    extraOrgs.push(C.orgId);
    await withOwner(async (owner) => {
      await owner.query(
        `INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')
         ON CONFLICT (org_id) DO UPDATE SET tier = EXCLUDED.tier, database_binding = EXCLUDED.database_binding`,
        [C.orgId],
      );
    });

    useToken(C.token);
    const updated = await callTool("update_company_settings", { currency: "EUR", fiscal_year_start_month: 7, sales_threshold: 1234.5 });
    expect(updated.isError, updated.content[0]?.text).toBeFalsy();

    // The row is in the enterprise database...
    const inEnterprise = await withEnterpriseOwner(async (owner) => {
      const { rows } = await owner.query("SELECT currency FROM company_settings WHERE org_id = $1", [C.orgId]);
      return rows[0];
    });
    expect(inEnterprise).toEqual({ currency: "EUR" });

    // ...and not in the shared one.
    const inShared = await withOwner(async (owner) => {
      const { rows } = await owner.query("SELECT currency FROM company_settings WHERE org_id = $1", [C.orgId]);
      return rows[0];
    });
    expect(inShared).toBeUndefined();

    await deleteCompanies([C.orgId], "HYPERDRIVE_ENTERPRISE");
    extraOrgs.splice(extraOrgs.indexOf(C.orgId), 1);
  }, 120_000);
});

describe("list_my_companies", () => {
  it("lists the caller's companies, marks the one in the token, and tells them to reconnect", async () => {
    const admin = await createTestUser("admin");
    const second = await addCompany(admin.userId, "member");
    await deleteCompanies([admin.orgId]);

    useToken(admin.token);
    const result = await callTool("list_my_companies", {});
    expect(result.isError, result.content[0]?.text).toBeFalsy();

    const companies = result.structuredContent.companies as { name: string; role: string; current: boolean }[];
    expect(companies).toHaveLength(2);
    const own = companies.find((c) => c.role === "admin")!;
    expect(own).toMatchObject({ name: await companyName(admin.orgId), current: true });
    const other = companies.find((c) => c.role === "member")!;
    expect(other).toMatchObject({ name: await companyName(second), current: false });
    // No company id goes to the model: no tool takes one.
    for (const c of companies) expect(Object.keys(c).sort()).toEqual(["current", "name", "role"]);

    expect(result.content[0]!.text).toContain("disconnect Stockroom");
    await deleteCompanies([admin.orgId, second]);
  });
});

describe("invite_member and remove_member", () => {
  it("creates a pending invitation, returns the same one twice, and refuses a member", async () => {
    const admin = await createTestUser("admin");
    const member = await createTestUser("member", admin.orgId);
    const email = `invitee-${crypto.randomUUID()}@example.com`;

    const first = await inviteByTool(admin, email);
    expect(first.isError, first.content[0]?.text).toBeFalsy();
    expect(first.structuredContent).toMatchObject({ email, role: "member", status: "pending" });
    expect(first.content[0]!.text).toContain("Stockroom sends no email");

    // The same call is idempotent: it returns the pending invitation, not a
    // second one.
    const second = await inviteByTool(admin, email);
    expect(second.structuredContent.accept_url).toBe(first.structuredContent.accept_url);

    const count = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM invitation WHERE organizationId = ? AND email = ? AND status = 'pending'`,
    )
      .bind(admin.orgId, email)
      .first<{ n: number }>();
    expect(count?.n).toBe(1);

    // A member cannot invite, even with a valid token.
    useToken(member.token);
    const refused = await callTool("invite_member", { email: `other-${crypto.randomUUID()}@example.com` });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("403 Forbidden");

    // An existing member is not invited a second time.
    const already = await inviteByTool(admin, `${member.userId}@example.com`);
    expect(already.isError).toBe(true);
    expect(already.content[0]!.text).toContain("already a member");
  });

  it("removes a member, refuses self-removal, and the removed member's next call is refused", async () => {
    const admin = await createTestUser("admin");
    const member = await createTestUser("member", admin.orgId);
    const member2 = await createTestUser("member", admin.orgId);
    await deleteCompanies([admin.orgId]);

    useToken(admin.token);
    const self = await callConfirmed("remove_member", { email: `${admin.userId}@example.com` });
    expect(self.isError).toBe(true);
    expect(self.content[0]!.text).toContain("can't remove yourself");

    const removed = await callConfirmed("remove_member", { email: `${member.userId}@example.com` });
    expect(removed.isError, removed.content[0]?.text).toBeFalsy();
    expect(removed.structuredContent).toEqual({ email: `${member.userId}@example.com`, removed: true });

    // The membership is gone in D1...
    const row = await env.DB.prepare("SELECT id FROM member WHERE userId = ? AND organizationId = ?")
      .bind(member.userId, admin.orgId)
      .first();
    expect(row).toBeNull();

    // ...so the token that worked a moment ago is refused at /mcp, before any tool runs.
    useToken(member.token);
    const refusedCall = await exports.default.fetch(modernCall("list_company_members", {}, 9));
    expect(refusedCall.status).toBe(403);

    // A member cannot remove anyone, and an address outside the company is a
    // clear error rather than a silent success.
    useToken(member2.token);
    const memberTry = await callConfirmed("remove_member", { email: `${admin.userId}@example.com` });
    expect(memberTry.isError).toBe(true);
    expect(memberTry.content[0]!.text).toContain("403 Forbidden");

    useToken(admin.token);
    const stranger = await callConfirmed("remove_member", { email: `nobody-${crypto.randomUUID()}@example.com` });
    expect(stranger.isError).toBe(true);
    expect(stranger.content[0]!.text).toContain("not a member");

    await deleteCompanies([admin.orgId]);
  });
});

describe("accepting an invitation", () => {
  it("refuses a different address and an unverified one, then joins with a verified match", async () => {
    const admin = await createTestUser("admin");
    await deleteCompanies([admin.orgId]);
    const company = await companyName(admin.orgId);

    const invitee = await signUp(`invitee-${crypto.randomUUID()}@example.com`);
    const other = await signUp(`other-${crypto.randomUUID()}@example.com`);
    await verifyEmail(other.userId);

    const invite = await inviteByTool(admin, (await env.DB.prepare('SELECT email FROM "user" WHERE id = ?').bind(invitee.userId).first<{ email: string }>())!.email);
    expect(invite.isError, invite.content[0]?.text).toBeFalsy();
    const id = new URL(invite.structuredContent.accept_url as string).searchParams.get("id")!;

    // Someone else's browser can't use the link, and the page doesn't reveal
    // the invited address or the company.
    const wrong = await getPage(`/accept-invitation?id=${id}`, other.cookie);
    expect(wrong.status).toBe(403);
    const wrongHtml = await wrong.text();
    expect(wrongHtml).not.toContain(company);

    // The invitee is signed in but has not verified the address yet.
    const unverified = await getPage(`/accept-invitation?id=${id}`, invitee.cookie);
    expect(unverified.status).toBe(403);
    expect(await unverified.text()).toContain("Verify your email first");

    // Verify it, and the page offers the join button.
    await verifyEmail(invitee.userId);
    const ready = await getPage(`/accept-invitation?id=${id}`, invitee.cookie);
    expect(ready.status).toBe(200);
    const readyHtml = await ready.text();
    expect(readyHtml).toContain(company);
    expect(readyHtml).toContain("Join");

    // POST joins; GET afterwards shows the result (Post/Redirect/Get, so a
    // refresh can't join twice).
    const post = await exports.default.fetch(
      new Request(`${ORIGIN}/accept-invitation`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", origin: ORIGIN, cookie: invitee.cookie },
        body: new URLSearchParams({ id }).toString(),
        redirect: "manual",
      }),
    );
    expect(post.status).toBe(303);
    expect(post.headers.get("location")).toBe(`/accept-invitation?id=${id}`);

    const done = await getPage(post.headers.get("location")!, invitee.cookie);
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("disconnect Stockroom");

    // The membership was added with the invited role, the invitation is used,
    // and the session now starts on the new company.
    const membership = await env.DB.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
      .bind(invitee.userId, admin.orgId)
      .first<{ role: string }>();
    expect(membership).toEqual({ role: "member" });
    const invitation = await env.DB.prepare("SELECT status FROM invitation WHERE id = ?").bind(id).first<{ status: string }>();
    expect(invitation).toEqual({ status: "accepted" });
    const session = await env.DB.prepare("SELECT activeOrganizationId FROM session WHERE userId = ? ORDER BY createdAt DESC LIMIT 1")
      .bind(invitee.userId)
      .first<{ activeOrganizationId: string }>();
    expect(session).toEqual({ activeOrganizationId: admin.orgId });

    // And the link can't be used a second time.
    const again = await getPage(`/accept-invitation?id=${id}`, invitee.cookie);
    expect(again.status).toBe(200);
    expect(await again.text()).toContain("already");

    await deleteCompanies([admin.orgId]);
  }, 120_000);
});
