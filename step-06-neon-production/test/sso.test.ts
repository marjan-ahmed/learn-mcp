import { env, exports } from "cloudflare:workers";
import { decodeJwt, exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ORG_CLAIM } from "../src/auth/claims";
import { RESOURCE } from "./auth";
import { modernCall, readReply } from "./mcp";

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
      scope: "openid offline_access",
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
