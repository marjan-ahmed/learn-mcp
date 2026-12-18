import { env, exports } from "cloudflare:workers";
import { decodeJwt } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ORG_CLAIM } from "../src/auth/claims";
import { escapeHtml } from "../src/auth/page-shell";
import { RESOURCE } from "./auth";
import { modernCall, readReply } from "./mcp";

// The whole sign-in, the way Claude or ChatGPT runs it, minus the browser:
// authorize -> sign-in page -> consent page -> code -> token -> /mcp.
//
// The AI app is a made-up client whose Client ID Metadata Document lives at
// https://app.example.com/oauth/client.json. Our server fetches that URL, so
// the test answers the fetch itself; nothing goes out to the internet.

const ORIGIN = env.BETTER_AUTH_URL; // http://localhost:8787
const CLIENT_ID = "https://app.example.com/oauth/client.json";
const REDIRECT_URI = "https://app.example.com/oauth/callback";
const CLIENT_DOCUMENT = {
  client_id: CLIENT_ID,
  client_name: "Example AI app",
  redirect_uris: [REDIRECT_URI],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

function serveClientDocument() {
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url === CLIENT_ID) return Response.json(CLIENT_DOCUMENT, { headers: { "cache-control": "max-age=300" } });
    return realFetch(input, init);
  });
}

afterEach(() => vi.restoreAllMocks());

// A tiny cookie jar, because the browser normally keeps the session cookie.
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

async function pkcePair() {
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  return { verifier, challenge };
}

describe("the full OAuth sign-in", () => {
  it("signs a new user up, gives them a company, and issues a token /mcp accepts", async () => {
    serveClientDocument();
    const jar = cookieJar();
    const { verifier, challenge } = await pkcePair();

    // 1. The app opens the authorize URL. Nobody is signed in: go to /sign-in.
    const authorize = new URL(`${ORIGIN}/api/auth/oauth2/authorize`);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      scope: "openid offline_access mcp:read mcp:write",
      state: "s1",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: RESOURCE,
    }).toString();
    const step1 = await exports.default.fetch(new Request(authorize, { redirect: "manual" }));
    jar.store(step1);
    expect(step1.status).toBe(302);
    const signIn = new URL(step1.headers.get("location")!, ORIGIN);
    expect(signIn.pathname).toBe("/sign-in");

    // 2. What our /sign-in page sends for a new account: sign up, with the
    //    signed request as oauth_query. Better Auth answers with the next page.
    const step2 = await exports.default.fetch(
      new Request(`${ORIGIN}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", origin: ORIGIN, cookie: jar.header() },
        body: JSON.stringify({
          email: `flow-${crypto.randomUUID()}@example.com`,
          password: "correct-horse-battery",
          name: "Flow Tester",
          oauth_query: signIn.search.slice(1),
        }),
      }),
    );
    jar.store(step2);
    expect(step2.status).toBe(200);
    const consent = new URL(((await step2.json()) as { url: string }).url, ORIGIN);
    expect(consent.pathname).toBe("/consent");

    // 3. What our /consent page sends when the user clicks Allow.
    const step3 = await exports.default.fetch(
      new Request(`${ORIGIN}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", origin: ORIGIN, cookie: jar.header() },
        body: JSON.stringify({ accept: true, oauth_query: consent.search.slice(1) }),
      }),
    );
    expect(step3.status).toBe(200);
    const callback = new URL(((await step3.json()) as { url: string }).url);
    expect(callback.origin + callback.pathname).toBe(REDIRECT_URI);
    expect(callback.searchParams.get("state")).toBe("s1");
    const code = callback.searchParams.get("code")!;
    expect(code).toBeTruthy();

    // 4. The app swaps the code for tokens (with its PKCE verifier).
    const step4 = await exports.default.fetch(
      new Request(`${ORIGIN}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT_URI,
          client_id: CLIENT_ID,
          code_verifier: verifier,
          resource: RESOURCE,
        }),
      }),
    );
    expect(step4.status).toBe(200);
    const tokens = (await step4.json()) as { access_token: string; refresh_token?: string };

    // The token is for our /mcp, and carries the user's personal company.
    const claims = decodeJwt(tokens.access_token);
    // (With the openid scope the audience also lists the userinfo endpoint.)
    expect([claims.aud].flat()).toContain(RESOURCE);
    const orgId = claims[ORG_CLAIM];
    expect(typeof orgId).toBe("string");
    const membership = await env.DB.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
      .bind(claims.sub, orgId)
      .first<{ role: string }>();
    expect(membership?.role).toBe("admin");
    expect(tokens.refresh_token).toBeTruthy();

    // 5. And /mcp accepts it.
    const request = modernCall("list_company_members", {}, 1);
    const headers = new Headers(request.headers);
    headers.set("authorization", `Bearer ${tokens.access_token}`);
    const mcp = await exports.default.fetch(new Request(request, { headers }));
    expect(mcp.status).toBe(200);
    expect((await readReply(mcp)).result?.isError).toBeFalsy();
  });

  it("makes a person in two companies pick one, and the token speaks for the company they picked", async () => {
    serveClientDocument();
    const jar = cookieJar();
    const { verifier, challenge } = await pkcePair();

    // 1. A normal sign-up (no OAuth query), the way a person joins the server
    //    before they are invited anywhere. It starts a browser session.
    const signUp = await exports.default.fetch(
      new Request(`${ORIGIN}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", origin: ORIGIN },
        body: JSON.stringify({
          email: `picker-${crypto.randomUUID()}@example.com`,
          password: "correct-horse-battery",
          name: "Picker Tester",
        }),
      }),
    );
    jar.store(signUp);
    expect(signUp.status).toBe(200);
    const userId = ((await signUp.json()) as { user: { id: string } }).user.id;

    // Their personal company already exists. Add a second membership directly
    // in D1: no tool creates companies or memberships.
    const secondOrgId = `org_pick_${crypto.randomUUID().slice(0, 8)}`;
    const secondName = `Second Company ${secondOrgId.slice(-4)}`;
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)").bind(
        secondOrgId,
        secondName,
        `pick-${secondOrgId.slice(-8)}`,
        now,
      ),
      env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)").bind(
        `mem_pick_${crypto.randomUUID().slice(0, 8)}`,
        secondOrgId,
        userId,
        now,
      ),
    ]);
    const personal = await env.DB.prepare("SELECT organizationId FROM member WHERE userId = ? AND organizationId != ?")
      .bind(userId, secondOrgId)
      .first<{ organizationId: string }>();
    const personalName = (
      await env.DB.prepare("SELECT name FROM organization WHERE id = ?").bind(personal!.organizationId).first<{ name: string }>()
    )!.name;

    // 2. Authorize while signed in. With two companies, Better Auth sends the
    //    browser to our picker instead of straight to consent.
    const authorize = new URL(`${ORIGIN}/api/auth/oauth2/authorize`);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      scope: "openid offline_access mcp:read mcp:write",
      state: "s2",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: RESOURCE,
    }).toString();
    const step1 = await exports.default.fetch(
      new Request(authorize, { headers: { cookie: jar.header() }, redirect: "manual" }),
    );
    expect(step1.status).toBe(302);
    const picker = new URL(step1.headers.get("location")!, ORIGIN);
    expect(picker.pathname).toBe("/select-company");

    // 3. The page lists both companies and nothing else.
    const page = await exports.default.fetch(
      new Request(picker, { headers: { cookie: jar.header() }, redirect: "manual" }),
    );
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain(secondName);
    expect(html).toContain(escapeHtml(personalName));

    // 4. A company the user doesn't belong to can't be made active, whatever
    //    the page posts. The plugin checks membership.
    const foreign = await exports.default.fetch(
      new Request(`${ORIGIN}/api/auth/organization/set-active`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", origin: ORIGIN, cookie: jar.header() },
        body: JSON.stringify({ organizationId: "org_not_mine" }),
      }),
    );
    expect(foreign.status).toBeGreaterThanOrEqual(400);

    // 5. Choose the second company, exactly as the page's script does...
    const setActive = await exports.default.fetch(
      new Request(`${ORIGIN}/api/auth/organization/set-active`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", origin: ORIGIN, cookie: jar.header() },
        body: JSON.stringify({ organizationId: secondOrgId }),
      }),
    );
    expect(setActive.status).toBe(200);
    const session = await env.DB.prepare("SELECT activeOrganizationId FROM session WHERE userId = ? ORDER BY createdAt DESC LIMIT 1")
      .bind(userId)
      .first<{ activeOrganizationId: string }>();
    expect(session).toEqual({ activeOrganizationId: secondOrgId });

    // ...then continue the OAuth flow. It goes on to consent, not back to the
    // picker, because this request is the continuation.
    const step2 = await exports.default.fetch(
      new Request(`${ORIGIN}/api/auth/oauth2/continue`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", origin: ORIGIN, cookie: jar.header() },
        body: JSON.stringify({ postLogin: true, oauth_query: picker.search.slice(1) }),
      }),
    );
    expect(step2.status).toBe(200);
    const consent = new URL(((await step2.json()) as { url: string }).url, ORIGIN);
    expect(consent.pathname).toBe("/consent");

    // 6. Allow, exchange the code, and the token carries the chosen company.
    const step3 = await exports.default.fetch(
      new Request(`${ORIGIN}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", origin: ORIGIN, cookie: jar.header() },
        body: JSON.stringify({ accept: true, oauth_query: consent.search.slice(1) }),
      }),
    );
    expect(step3.status).toBe(200);
    const callback = new URL(((await step3.json()) as { url: string }).url);
    const code = callback.searchParams.get("code")!;
    const step4 = await exports.default.fetch(
      new Request(`${ORIGIN}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT_URI,
          client_id: CLIENT_ID,
          code_verifier: verifier,
          resource: RESOURCE,
        }),
      }),
    );
    expect(step4.status).toBe(200);
    const claims = decodeJwt(((await step4.json()) as { access_token: string }).access_token);
    expect(claims[ORG_CLAIM]).toBe(secondOrgId);
  });
});
