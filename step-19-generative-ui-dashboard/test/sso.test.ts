import { env, exports } from "cloudflare:workers";
import { decodeJwt, exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ORG_CLAIM } from "../src/auth/claims";
import { forTenant } from "../src/db/tenant";
import { RESOURCE } from "./auth";
import { modernCall, readReply } from "./mcp";
import { deleteCompanies, enterpriseConfigured, requireDatabase, withEnterpriseOwner, withOwner } from "./neon";

// Single sign-on with a company's own identity provider (IdP), inside the
// connector's OAuth sign-in. The AI app talks only to our OAuth server; our
// /sign-in page sends the person to their company's IdP and back.
//
// The company is "Acme" (acme.example). Its IdP and the AI app's client
// document are answered by the test itself; nothing goes out to the internet.

const ORIGIN = env.BETTER_AUTH_URL;
const IDP = "https://idp.acme.example";
const IDP_CLIENT_ID = "stockroom-at-acme";
const APP_ID = "https://app.example.com/sso-test/client.json";
const APP_REDIRECT = "https://app.example.com/sso-test/callback";

afterEach(() => vi.restoreAllMocks());

function cookieJar() {
  const cookies = new Map<string, string>();
  return {
    header: () => [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
    store(res: Response) {
      for (const line of res.headers.getSetCookie()) {
        const [pair] = line.split(";");
        const eq = pair!.indexOf("=");
        cookies.set(pair!.slice(0, eq).trim(), pair!.slice(eq + 1));
      }
    },
  };
}

// Sign-in routes are rate limited per address, so each request comes from
// its own made-up address, as if from different people.
const someAddress = () => `198.51.100.${Math.floor(Math.random() * 250) + 1}`;

const json = (jar: ReturnType<typeof cookieJar>, body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json", origin: ORIGIN, cookie: jar.header(), "cf-connecting-ip": someAddress() },
  body: JSON.stringify(body),
});

async function call(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(new Request(new URL(path, ORIGIN), { redirect: "manual", ...init }));
}

// Signs up an ordinary user (with their personal company) and returns their cookies and company.
async function signUp(email: string) {
  const jar = cookieJar();
  const res = await call("/api/auth/sign-up/email", json(jar, { email, password: "correct-horse-battery", name: email.split("@")[0] }));
  expect(res.status).toBe(200);
  jar.store(res);
  const { user } = (await res.json()) as { user: { id: string } };
  const member = await env.DB.prepare("SELECT organizationId FROM member WHERE userId = ?").bind(user.id).first<{ organizationId: string }>();
  return { jar, userId: user.id, orgId: member!.organizationId };
}

// A fake company IdP: authorize is never fetched (the browser would go
// there), the token endpoint returns an ID token we sign, and the JWKS
// endpoint publishes our public key.
async function fakeIdp(user: { sub: string; email: string; name: string }) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url === APP_ID) {
      return Response.json({
        client_id: APP_ID,
        client_name: "Example AI app",
        redirect_uris: [APP_REDIRECT],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      });
    }
    if (url === `${IDP}/jwks`) return Response.json({ keys: [jwk] });
    if (url === `${IDP}/token`) {
      const idToken = await new SignJWT({ email: user.email, email_verified: true, name: user.name })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(IDP)
        .setAudience(IDP_CLIENT_ID)
        .setSubject(user.sub)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
      return Response.json({ access_token: "idp-access-token", token_type: "Bearer", expires_in: 300, id_token: idToken });
    }
    return realFetch(input, init);
  });
}

// An Acme admin registers Acme's IdP for Acme's company, the way the docs show.
async function registerAcmeIdp(admin: { jar: ReturnType<typeof cookieJar>; orgId: string }, providerId: string, domain: string) {
  return call(
    "/api/auth/sso/register",
    json(admin.jar, {
      providerId,
      issuer: IDP,
      domain,
      organizationId: admin.orgId,
      oidcConfig: {
        clientId: IDP_CLIENT_ID,
        clientSecret: "test-only-idp-secret",
        skipDiscovery: true,
        authorizationEndpoint: `${IDP}/authorize`,
        tokenEndpoint: `${IDP}/token`,
        jwksEndpoint: `${IDP}/jwks`,
        scopes: ["openid", "email", "profile"],
      },
    }),
  );
}

// What the company does with its DNS record. The real check is a TXT lookup.
async function markDomainVerified(providerId: string) {
  await env.DB.prepare("UPDATE ssoProvider SET domainVerified = 1 WHERE providerId = ?").bind(providerId).run();
}

async function pkcePair() {
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return { verifier, challenge };
}

describe("company sign-in (SSO) through the connector's OAuth flow", () => {
  it("signs Acme staff into Acme's company as members, and gives the AI app our own token", async () => {
    const id = crypto.randomUUID().slice(0, 8);
    const domain = `acme-${id}.example`;
    const providerId = `acme-${id}`;
    const staff = { sub: `okta-user-${id}`, email: `sam@${domain}`, name: "Sam Staff" };
    await fakeIdp(staff);

    // Acme's admin registers the IdP for their company, and proves the domain.
    const admin = await signUp(`it-admin@${domain}`);
    const registered = await registerAcmeIdp(admin, providerId, domain);
    expect(registered.status).toBe(200);
    await markDomainVerified(providerId);

    // 1. The AI app starts its sign-in at our server.
    const jar = cookieJar();
    const { verifier, challenge } = await pkcePair();
    const authorize = new URL("/api/auth/oauth2/authorize", ORIGIN);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: APP_ID,
      redirect_uri: APP_REDIRECT,
      scope: "openid offline_access mcp:read mcp:write",
      state: "app-state",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: RESOURCE,
    }).toString();
    const step1 = await call(authorize.toString());
    jar.store(step1);
    const signIn = new URL(step1.headers.get("location")!, ORIGIN);
    expect(signIn.pathname).toBe("/sign-in");

    // 2. Sam chooses "Sign in with your company": our server finds Acme's IdP
    //    by the email's domain and sends the browser there.
    const step2 = await call("/api/auth/sign-in/sso", json(jar, { email: staff.email, callbackURL: "/", oauth_query: signIn.search.slice(1) }));
    expect(step2.status).toBe(200);
    jar.store(step2);
    const idpAuthorize = new URL(((await step2.json()) as { url: string }).url);
    expect(idpAuthorize.origin + idpAuthorize.pathname).toBe(`${IDP}/authorize`);
    expect(idpAuthorize.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/sso/callback/${providerId}`);

    // 3. Sam signs in at Acme (not simulated), and Acme sends the browser back with a code.
    const callback = new URL(`/api/auth/sso/callback/${providerId}`, ORIGIN);
    callback.search = new URLSearchParams({ code: "idp-code", state: idpAuthorize.searchParams.get("state")! }).toString();
    // (A browser navigation, which is what the IdP's redirect is.)
    const step3 = await call(callback.toString(), { headers: { cookie: jar.header(), accept: "text/html", "sec-fetch-mode": "navigate" } });
    jar.store(step3);
    expect(step3.status).toBe(302);
    // The connector's OAuth flow carries on: to our consent page.
    const consent = new URL(step3.headers.get("location")!, ORIGIN);
    expect(consent.pathname).toBe("/consent");

    // Sam joined Acme's company as a member, and got no personal company.
    const samId = (await env.DB.prepare(`SELECT id FROM "user" WHERE email = ?`).bind(staff.email).first<{ id: string }>())!.id;
    const memberships = await env.DB.prepare("SELECT organizationId, role FROM member WHERE userId = ?").bind(samId).all<{ organizationId: string; role: string }>();
    expect(memberships.results).toEqual([{ organizationId: admin.orgId, role: "member" }]);

    // 4. Allow, then the AI app swaps the code for OUR token.
    const step4 = await call("/api/auth/oauth2/consent", json(jar, { accept: true, oauth_query: consent.search.slice(1) }));
    expect(step4.status).toBe(200);
    const code = new URL(((await step4.json()) as { url: string }).url).searchParams.get("code")!;
    const step5 = await call("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: APP_REDIRECT, client_id: APP_ID, code_verifier: verifier, resource: RESOURCE }),
    });
    expect(step5.status).toBe(200);
    const { access_token } = (await step5.json()) as { access_token: string };
    const claims = decodeJwt(access_token);
    expect(claims.iss).toBe(`${ORIGIN}/api/auth`); // ours, not Acme's IdP
    expect([claims.aud].flat()).toContain(RESOURCE);
    expect(claims[ORG_CLAIM]).toBe(admin.orgId);

    // 5. Our rules still apply: Sam is a member, so the admin tool says 403.
    const request = modernCall("list_company_members", {}, 1);
    const headers = new Headers(request.headers);
    headers.set("authorization", `Bearer ${access_token}`);
    const reply = await readReply(await exports.default.fetch(new Request(request, { headers })));
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]!.text).toContain("403 Forbidden");
  });

  it("won't use a provider until its domain is verified", async () => {
    const id = crypto.randomUUID().slice(0, 8);
    const domain = `unverified-${id}.example`;
    const admin = await signUp(`admin@${domain}`);
    expect((await registerAcmeIdp(admin, `unverified-${id}`, domain)).status).toBe(200);

    const res = await call("/api/auth/sign-in/sso", json(cookieJar(), { email: `sam@${domain}`, callbackURL: "/" }));
    expect(res.status).toBe(401);
    expect(await res.text()).toContain("not been verified");
  });

  it("only lets a company's admin register a provider, and only for a company", async () => {
    const id = crypto.randomUUID().slice(0, 8);
    const domain = `acme2-${id}.example`;
    const admin = await signUp(`admin@${domain}`);

    // No company named: refused.
    const noOrg = await call(
      "/api/auth/sso/register",
      json(admin.jar, { providerId: `x-${id}`, issuer: IDP, domain, oidcConfig: { clientId: "c", clientSecret: "s", skipDiscovery: true } }),
    );
    expect(noOrg.status).toBe(400);

    // A plain member of Acme's company: refused.
    const member = await signUp(`member@${domain}`);
    await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
      .bind(`m-${id}`, admin.orgId, member.userId, new Date().toISOString())
      .run();
    const byMember = await registerAcmeIdp({ jar: member.jar, orgId: admin.orgId }, `y-${id}`, domain);
    expect(byMember.status).toBe(403);
  });
});

// Step 7, prompt 6: the company that brings its own identity provider is the
// enterprise company, with its own database. Signing in through its IdP must
// land the person in that company, as a member, AND in that company's database:
// the IdP decides who the person is, our records decide which company and
// which database. The flow is the same as the first test above, condensed.

// Steps 1 to 3 of the connector sign-in through a company IdP: the AI app
// starts, the person picks company sign-in, the IdP sends them back. Returns
// where our server sends the browser next (the consent page, or an error).
async function throughCompanyIdp(staff: { email: string }, providerId: string, jar = cookieJar()) {
  const { verifier, challenge } = await pkcePair();
  const authorize = new URL("/api/auth/oauth2/authorize", ORIGIN);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: APP_ID,
    redirect_uri: APP_REDIRECT,
    scope: "openid offline_access mcp:read mcp:write",
    state: "app-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
  }).toString();
  const step1 = await call(authorize.toString(), { headers: { cookie: jar.header() } });
  jar.store(step1);
  const signIn = new URL(step1.headers.get("location")!, ORIGIN);

  const step2 = await call("/api/auth/sign-in/sso", json(jar, { email: staff.email, callbackURL: "/", oauth_query: signIn.search.slice(1) }));
  expect(step2.status).toBe(200);
  jar.store(step2);
  const idpAuthorize = new URL(((await step2.json()) as { url: string }).url);

  const callback = new URL(`/api/auth/sso/callback/${providerId}`, ORIGIN);
  callback.search = new URLSearchParams({ code: "idp-code", state: idpAuthorize.searchParams.get("state")! }).toString();
  const step3 = await call(callback.toString(), { headers: { cookie: jar.header(), accept: "text/html", "sec-fetch-mode": "navigate" } });
  jar.store(step3);
  expect(step3.status).toBe(302);
  return { jar, verifier, next: new URL(step3.headers.get("location")!, ORIGIN) };
}

// The whole sign-in: through the IdP, consent, and the code exchange. Returns
// the access token our OAuth server issues to the AI app.
async function signInThroughCompanyIdp(staff: { email: string }, providerId: string): Promise<string> {
  const { jar, verifier, next: consent } = await throughCompanyIdp(staff, providerId);
  return finishAtConsent(jar, verifier, consent);
}

// Steps 4 and 5: allow on the consent page, then the AI app swaps the code.
async function finishAtConsent(jar: ReturnType<typeof cookieJar>, verifier: string, consent: URL): Promise<string> {
  expect(consent.pathname).toBe("/consent");
  const step4 = await call("/api/auth/oauth2/consent", json(jar, { accept: true, oauth_query: consent.search.slice(1) }));
  expect(step4.status).toBe(200);
  const code = new URL(((await step4.json()) as { url: string }).url).searchParams.get("code")!;
  const step5 = await call("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: APP_REDIRECT, client_id: APP_ID, code_verifier: verifier, resource: RESOURCE }),
  });
  expect(step5.status).toBe(200);
  return ((await step5.json()) as { access_token: string }).access_token;
}

async function toolAs(token: string, tool: string, args: Record<string, unknown> = {}) {
  const request = modernCall(tool, args, 1);
  const headers = new Headers(request.headers);
  headers.set("authorization", `Bearer ${token}`);
  return readReply(await exports.default.fetch(new Request(request, { headers })));
}

describe("company sign-in for an enterprise company (step 8)", { timeout: 180_000 }, () => {
  it("lands the company's staff in its own database, as members", async (ctx) => {
    requireDatabase();
    if (!enterpriseConfigured()) {
      ctx.skip("No enterprise database configured (see .env.example).");
      return;
    }
    const id = crypto.randomUUID().slice(0, 8);
    const domain = `retail-${id}.example`;
    const providerId = `retail-${id}`;
    const staff = { sub: `idp-user-${id}`, email: `sam@${domain}`, name: "Sam Staff" };
    await fakeIdp(staff);

    // The retailer's admin registers its IdP for its company; an operator
    // (not a tool) moves the company to its own database.
    const admin = await signUp(`it-admin@${domain}`);
    expect((await registerAcmeIdp(admin, providerId, domain)).status).toBe(200);
    await markDomainVerified(providerId);
    await withOwner((owner) =>
      owner.query("INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')", [admin.orgId]),
    );
    // One unmistakable customer, written ONLY to the enterprise database.
    await forTenant({ orgId: admin.orgId, databaseBinding: "HYPERDRIVE_ENTERPRISE" }, async (client) => {
      await client.query(`INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, 'Retail Gear')`, [admin.orgId]);
      await client.query(`INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Retail SSO Buyer', 'buyer@retail.example', 'Ssoville')`, [admin.orgId]);
      await client.query(`INSERT INTO products (org_id, product_id, category_id, name, price) VALUES ($1, 1, 1, 'Retail Widget', 10)`, [admin.orgId]);
      await client.query(`INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, 1, 1, '2026-11-20')`, [admin.orgId]);
      await client.query(`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1, 1, 2, 10)`, [admin.orgId]);
    });

    try {
      const token = await signInThroughCompanyIdp(staff, providerId);
      expect(decodeJwt(token)[ORG_CLAIM]).toBe(admin.orgId);

      // A member of the retailer's company, never an admin: the IdP can't grant that.
      const samId = (await env.DB.prepare(`SELECT id FROM "user" WHERE email = ?`).bind(staff.email).first<{ id: string }>())!.id;
      const memberships = await env.DB.prepare("SELECT organizationId, role FROM member WHERE userId = ?").bind(samId).all();
      expect(memberships.results).toEqual([{ organizationId: admin.orgId, role: "member" }]);

      // Reads come from the enterprise database: the customer exists only there.
      const orders = await toolAs(token, "list_orders");
      expect(orders.result?.isError).toBeFalsy();
      expect(orders.result?.structuredContent.orders.map((o: { customer: string }) => o.customer)).toEqual(["Retail SSO Buyer"]);
      const shared = await withOwner((owner) => owner.query<{ n: string }>("SELECT count(*) AS n FROM customers WHERE org_id = $1", [admin.orgId]));
      expect(shared.rows[0]!.n).toBe("0");

      // And our rules still apply: a member gets 403 from the admin tools.
      const settings = await toolAs(token, "update_company_settings", { currency: "EUR" });
      expect(settings.result?.isError).toBe(true);
      expect(settings.result?.content[0]!.text).toContain("403 Forbidden");

      // Removing Sam in Stockroom cuts the token off on the next call, even
      // though the company's IdP would still sign Sam in.
      await env.DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(samId, admin.orgId).run();
      const again = modernCall("list_orders", {}, 2);
      const againHeaders = new Headers(again.headers);
      againHeaders.set("authorization", `Bearer ${token}`);
      const after = await exports.default.fetch(new Request(again, { headers: againHeaders }));
      expect(after.status).toBe(403);
    } finally {
      await deleteCompanies([admin.orgId], "HYPERDRIVE_ENTERPRISE");
      // Nothing of the test company is left in the enterprise database.
      const left = await withEnterpriseOwner((owner) => owner.query<{ n: string }>("SELECT count(*) AS n FROM customers WHERE org_id = $1", [admin.orgId]));
      expect(left.rows[0]!.n).toBe("0");
    }
  });

  // Someone who already has an account (and a personal company) with the same
  // email. Better Auth links the IdP's identity to that account only if the
  // account's own email is verified: otherwise whoever signed up first with
  // someone else's address would get their later SSO sign-in.

  async function existingUserAndProvider(prefix: string) {
    const id = crypto.randomUUID().slice(0, 8);
    const domain = `${prefix}-${id}.example`;
    const providerId = `${prefix}-${id}`;
    const sam = await signUp(`sam@${domain}`);
    await fakeIdp({ sub: `idp-user-${id}`, email: `sam@${domain}`, name: "Sam Staff" });
    const admin = await signUp(`it-admin@${domain}`);
    expect((await registerAcmeIdp(admin, providerId, domain)).status).toBe(200);
    await markDomainVerified(providerId);
    return { sam, admin, providerId, email: `sam@${domain}` };
  }

  it("won't link the IdP to an existing account whose email isn't verified", async () => {
    const { sam, admin, providerId, email } = await existingUserAndProvider("unlinked");

    const { next } = await throughCompanyIdp({ email }, providerId);
    expect(next.pathname).not.toBe("/consent");
    expect(next.searchParams.get("error")).toMatch(/account.not.linked/);

    // Sam was not added to the IdP's company, and kept only their own.
    const memberships = await env.DB.prepare("SELECT organizationId FROM member WHERE userId = ?").bind(sam.userId).all();
    expect(memberships.results).toEqual([{ organizationId: sam.orgId }]);
    expect(memberships.results).not.toContainEqual({ organizationId: admin.orgId });
  });

  it("someone with a verified account and another company chooses one at sign-in, with the IdP's company preselected, and keeps both", async () => {
    requireDatabase();
    const { sam, admin, providerId, email } = await existingUserAndProvider("retail2");
    // Sam proved their email (in production, by the verification link).
    await env.DB.prepare(`UPDATE "user" SET emailVerified = 1 WHERE id = ?`).bind(sam.userId).run();

    // Sam now belongs to two companies, so the sign-in stops at the company
    // picker (step 7, prompt 5) instead of going straight to consent.
    const { jar, verifier, next } = await throughCompanyIdp({ email }, providerId);
    expect(next.pathname).toBe("/select-company");

    // The picker lists both and preselects the IdP's company: the session
    // started there (the session hook in src/auth/options.ts).
    const picker = await call(next.toString(), { headers: { cookie: jar.header() } });
    const html = await picker.text();
    expect(html).toContain(`value="${admin.orgId}" checked`);
    expect(html).toContain(`value="${sam.orgId}"`);
    expect(html).not.toContain(`value="${sam.orgId}" checked`);

    // Sam keeps the preselected company, exactly as the page's script does.
    const post = (path: string, body: unknown) => call(path, json(jar, body));
    const setActive = await post("/api/auth/organization/set-active", { organizationId: admin.orgId });
    expect(setActive.status).toBe(200);
    jar.store(setActive);
    const continued = await post("/api/auth/oauth2/continue", { postLogin: true, oauth_query: next.search.slice(1) });
    expect(continued.status).toBe(200);
    jar.store(continued);
    const consent = new URL(((await continued.json()) as { url: string }).url, ORIGIN);

    const token = await finishAtConsent(jar, verifier, consent);
    // The token speaks for the company chosen, the IdP's, not Sam's personal one.
    expect(decodeJwt(token)[ORG_CLAIM]).toBe(admin.orgId);

    const memberships = await env.DB.prepare("SELECT organizationId, role FROM member WHERE userId = ? ORDER BY role").bind(sam.userId).all();
    expect(memberships.results).toEqual([
      { organizationId: sam.orgId, role: "admin" },
      { organizationId: admin.orgId, role: "member" },
    ]);

    // list_my_companies shows both, marks the IdP's as current, and can't switch.
    const companies = await toolAs(token, "list_my_companies");
    const listed = companies.result?.structuredContent.companies as { role: string; current: boolean }[];
    expect(listed).toHaveLength(2);
    expect(listed.filter((c) => c.current)).toEqual([expect.objectContaining({ role: "member", current: true })]);
  });
});