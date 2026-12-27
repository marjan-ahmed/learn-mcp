import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { personalOrgId } from "../src/auth/roles";
import { cookieJar, newGoogleUser, ORIGIN, sessionOf, signIn, type GoogleUser, type Jar } from "./google";

// Signing in, with Google or a password: what it creates and what it keeps.

afterEach(() => vi.restoreAllMocks());

async function person(name?: string): Promise<{ jar: Jar; google: GoogleUser; userId: string }> {
  const jar = cookieJar();
  const google = newGoogleUser(name);
  await signIn(jar, google);
  return { jar, google, userId: (await sessionOf(jar))!.user.id };
}
const memberships = async (userId: string) =>
  (await env.DB.prepare("SELECT organizationId AS org, role FROM member WHERE userId = ?").bind(userId).all<{ org: string; role: string }>()).results;

describe("a first sign-in with Google", () => {
  it("makes the person a study space of their own, once", async () => {
    const { jar, google, userId } = await person();
    const own = [{ org: personalOrgId(userId), role: "student" }];
    expect(await memberships(userId)).toEqual(own);
    await signIn(jar, google);
    expect(await memberships(userId)).toEqual(own);
    expect((await sessionOf(jar))!.session.activeOrganizationId).toBe(personalOrgId(userId));
  });

  it("gives two people two different spaces", async () => {
    const [a, b] = [await person(), await person()];
    expect((await memberships(a.userId))[0]!.org).not.toBe((await memberships(b.userId))[0]!.org);
  });

  it("keeps a name and an email, and no photo, Google token, address or browser name", async () => {
    const { userId, google } = await person("Amna Khan");
    const row = await env.DB.prepare(`SELECT name, email, image FROM "user" WHERE id = ?`).bind(userId).first();
    expect(row).toEqual({ name: "Amna Khan", email: google.email, image: null });
    const account = await env.DB.prepare("SELECT accessToken, refreshToken, idToken, password FROM account WHERE userId = ?").bind(userId).first();
    expect(account).toEqual({ accessToken: null, refreshToken: null, idToken: null, password: null });
    const sessions = await env.DB.prepare("SELECT ipAddress, userAgent FROM session WHERE userId = ?").bind(userId).all();
    for (const s of sessions.results) expect(s).toEqual({ ipAddress: null, userAgent: null });
  });

});

describe("a password account", () => {
  const post = (path: string, body: unknown) =>
    exports.default.fetch(
      new Request(`${ORIGIN}/api/auth/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify(body),
      }),
    );

  it("keeps only a hash of the password, and gets its own study space", async () => {
    const email = `${crypto.randomUUID()}@example.com`;
    const password = "correct-horse-battery";
    const res = await post("sign-up/email", { email, password, name: "Sara" });
    expect(res.status).toBe(200);
    const userId = ((await res.json()) as { user: { id: string } }).user.id;
    const account = await env.DB.prepare("SELECT password FROM account WHERE userId = ?").bind(userId).first<{ password: string }>();
    expect(account!.password).toBeTruthy();
    expect(account!.password).not.toContain(password);
    expect(await memberships(userId)).toEqual([{ org: personalOrgId(userId), role: "student" }]);
    expect((await post("sign-in/email", { email, password })).status).toBe(200);
    expect((await post("sign-in/email", { email, password: "not-the-password" })).status).toBe(401);
  });

  it("refuses a short password", async () => {
    const res = await post("sign-up/email", { email: `${crypto.randomUUID()}@example.com`, password: "short", name: "x" });
    expect(res.status).toBe(400);
  });

  it("is not opened to Google by the same unverified address", async () => {
    const google = newGoogleUser();
    expect((await post("sign-up/email", { email: google.email, password: "correct-horse-battery", name: "Squatter" })).status).toBe(200);
    const jar = cookieJar();
    await signIn(jar, google);
    expect(await sessionOf(jar)).toBeNull();
  });
});

describe("the organization plugin's own routes", () => {
  it("are all closed, so nobody can create a group, invite or join one", async () => {
    const { jar, userId } = await person();
    const org = { organizationId: personalOrgId(userId) };
    const call = (method: string, path: string, body?: unknown) =>
      exports.default.fetch(
        new Request(`${ORIGIN}/api/auth/organization/${path}`, {
          method,
          headers: { "content-type": "application/json", origin: ORIGIN, cookie: jar.header() },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      );
    const answers = await Promise.all([
      call("GET", `list-members?organizationId=${org.organizationId}`),
      call("POST", "set-active", org),
      call("POST", "create", { name: "x", slug: "x" }),
      call("POST", "invite-member", { ...org, email: "x@example.com", role: "student" }),
      call("POST", "accept-invitation", { invitationId: "x" }),
      call("POST", "leave", org),
    ]);
    for (const res of answers) expect(res.status).toBe(404);
  });
});
