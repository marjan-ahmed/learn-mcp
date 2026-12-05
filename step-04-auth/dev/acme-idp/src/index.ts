import { oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { env } from "cloudflare:workers";
import { buildAcmeOptions } from "./options";
import { consentPage, signInPage } from "./pages";

// Acme ID: a pretend company identity provider (OpenID Connect), only for
// testing step 04's "Sign in with your company (SSO)".

function createAuth() {
  return betterAuth(
    buildAcmeOptions({ database: env.DB, secret: env.BETTER_AUTH_SECRET, baseURL: env.BETTER_AUTH_URL, emailDomain: env.ACME_EMAIL_DOMAIN }),
  );
}
let instance: ReturnType<typeof createAuth> | undefined;
// Created inside the first request: Workers allows no I/O at startup.
const getAuth = () => (instance ??= createAuth());

// Compares two strings in constant time, so the setup token can't be guessed
// from how long the check takes.
function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

// Acme's IT registers Stockroom as an app, once, and gets the client ID and
// secret to give Stockroom. Protected by the SETUP_TOKEN secret.
async function createStockroomClient(request: Request): Promise<Response> {
  const given = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!env.SETUP_TOKEN || !sameSecret(given, env.SETUP_TOKEN)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  // Better Auth records which signed-in user created each client, so the
  // setup signs in as Acme's IT admin account (it@<domain>) first. Its
  // password is the setup token, so it's as secret as the token itself.
  const auth = getAuth();
  const itAdmin = { email: `it@${env.ACME_EMAIL_DOMAIN}`, password: env.SETUP_TOKEN };
  const signedIn =
    (await auth.api.signInEmail({ body: itAdmin, returnHeaders: true }).catch(() => null))?.headers ??
    (await auth.api.signUpEmail({ body: { ...itAdmin, name: "Acme IT" }, returnHeaders: true })).headers;
  const cookie = signedIn
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

  let client;
  try {
    client = await auth.api.adminCreateOAuthClient({
      headers: { cookie },
    body: {
      client_name: "Stockroom",
      redirect_uris: [env.STOCKROOM_REDIRECT_URI],
      token_endpoint_auth_method: "client_secret_basic",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: "openid profile email",
      // Acme's IT approved Stockroom for all staff, so no Acme consent screen.
      skip_consent: true,
      require_pkce: true,
    },
  });
  } catch (err) {
    // Better Auth's errors carry a body that says what was wrong.
    const body = { status: (err as { status?: unknown }).status, body: (err as { body?: unknown }).body };
    console.error(JSON.stringify({ event: "setup_client_error", body, message: err instanceof Error ? err.message : String(err) }));
    return Response.json({ error: "could_not_create_client", detail: body ?? null }, { status: 400 });
  }
  return Response.json({ client_id: client.client_id, client_secret: client.client_secret }, { headers: { "cache-control": "no-store" } });
}

export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);

    // OIDC discovery lives under the issuer (<origin>/api/auth), as the spec puts it.
    if (pathname === "/api/auth/.well-known/openid-configuration" && request.method === "GET") {
      return oauthProviderOpenIdConfigMetadata(getAuth())(request);
    }
    if (pathname.startsWith("/api/auth/")) return getAuth().handler(request);

    if (pathname === "/sign-in" && request.method === "GET") return signInPage(env.ACME_EMAIL_DOMAIN);
    if (pathname === "/consent" && request.method === "GET") return consentPage();
    if (pathname === "/setup/stockroom-client" && request.method === "POST") return createStockroomClient(request);

    if (pathname === "/") return new Response("Acme ID: a pretend company sign-in for testing Stockroom's SSO.\n");
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
