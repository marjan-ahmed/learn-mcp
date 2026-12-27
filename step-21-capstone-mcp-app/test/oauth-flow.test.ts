import { env, exports } from "cloudflare:workers";
import { decodeJwt } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ORG_CLAIM } from "../src/auth/claims";
import { personalOrgId } from "../src/auth/roles";
import { RESOURCE } from "./auth";
import { cookieJar, googleAnswers, newGoogleUser, ORIGIN, serve, sessionOf, signIn } from "./google";
import { modernCall, readReply } from "./mcp";

// The whole connection, the way Claude or ChatGPT runs it, minus the browser:
// authorize -> sign-in page -> Google -> consent page -> code -> token -> /mcp.
//
// The AI app is a made-up client whose Client ID Metadata Document lives at
// https://app.example.com/oauth/client.json. The test answers that URL and
// Google's itself.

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
const clientAnswer = { [CLIENT_ID]: () => Response.json(CLIENT_DOCUMENT, { headers: { "cache-control": "max-age=300" } }) };

afterEach(() => vi.restoreAllMocks());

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
  it("signs a new user up, gives them a study space of their own, and issues a token /mcp accepts", async () => {
    const google = newGoogleUser();
    serve({ ...clientAnswer, ...googleAnswers(google) });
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
    const signIn1 = new URL(step1.headers.get("location")!, ORIGIN);
    expect(signIn1.pathname).toBe("/sign-in");

    // 2. "Continue with Google", with the signed request as oauth_query. After
    //    Google the browser goes straight on to the consent page.
    const step2 = await signIn(jar, google, signIn1.search.slice(1));
    expect(step2.status).toBe(302);
    const consent = new URL(step2.headers.get("location")!, ORIGIN);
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

    // The token is for our /mcp, and carries their own org.
    const claims = decodeJwt(tokens.access_token);
    // (With the openid scope the audience also lists the userinfo endpoint.)
    expect([claims.aud].flat()).toContain(RESOURCE);
    const orgId = claims[ORG_CLAIM];
    expect(orgId).toBe(personalOrgId(claims.sub!));
    const membership = await env.DB.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
      .bind(claims.sub, orgId)
      .first<{ role: string }>();
    expect(membership?.role).toBe("student");
    expect(tokens.refresh_token).toBeTruthy();

    // 5. And /mcp accepts it.
    const request = modernCall("my_progress", {}, 1);
    const headers = new Headers(request.headers);
    headers.set("authorization", `Bearer ${tokens.access_token}`);
    const mcp = await exports.default.fetch(new Request(request, { headers }));
    expect(mcp.status).toBe(200);
    expect((await readReply(mcp)).result?.isError).toBeFalsy();
  });

  it("lets a new email account carry the app's request on to the consent page", async () => {
    serve(clientAnswer);
    const { challenge } = await pkcePair();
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
    const step1 = await exports.default.fetch(new Request(authorize, { redirect: "manual" }));
    const signInUrl = new URL(step1.headers.get("location")!, ORIGIN);

    // What "Create account" on /sign-in sends.
    const res = await exports.default.fetch(
      new Request(`${ORIGIN}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", origin: ORIGIN },
        body: JSON.stringify({ name: "Sara", email: `${crypto.randomUUID()}@example.com`, password: "correct-horse-battery", oauth_query: signInUrl.search.slice(1) }),
      }),
    );
    expect(res.status).toBe(200);
    const next = (await res.json()) as { url?: string };
    expect(new URL(next.url!, ORIGIN).pathname).toBe("/consent");
  });
});
