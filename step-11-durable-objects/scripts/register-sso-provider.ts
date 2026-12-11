// Registers the enterprise company's identity provider (Auth0) for its
// company, the way a company admin would (step 7, prompt 6):
//
//   npm run sso:register -- <baseUrl> <orgId> <emailDomain>
//
//   npm run sso:register -- http://localhost:8787 <orgId> acme-retail.example        (npm run dev)
//   npm run sso:register -- https://learn-mcp-step-11.marjanahmed-dev.workers.dev <orgId> acme-retail.example --deployed
//
// In Windows PowerShell, npm swallows the "--" and takes --deployed as its
// own option ("Unknown cli config"), so the script never sees it. There, run
// node directly instead:
//   node --env-file=.env scripts/register-sso-provider.ts https://learn-mcp-step-11.marjanahmed-dev.workers.dev <orgId> acme-retail.example --deployed
//
// What it does, over HTTP, exactly like the admin's browser would:
//   1. signs in as the company's admin (email and password), keeping the cookie;
//   2. POSTs /api/auth/sso/register with providerId "auth0-acme", Auth0's
//      issuer, the email domain, the company (organizationId) and the OIDC client.
// The server fetches Auth0's discovery document itself, which is why Auth0's
// origin is in SSO_IDP_ORIGINS (cloudflare.config.ts).
//
// Secrets: the Auth0 client ID and secret are read from .env (git-ignored) as
// CLIENT_ID_AUTH0 and CLIENT_SECRET_AUTH0; the admin's password is typed in at
// the prompt (or SSO_ADMIN_PASSWORD), never saved. Nothing secret is printed.
//
// After it, the provider still can't sign anyone in: the domain must be
// verified first (domainVerification in src/auth/options.ts). See NOTES.md.
import { createInterface } from "node:readline/promises";

const PROVIDER_ID = "auth0-acme";
// Auth0's issuer ends in "/", and the OIDC check compares it exactly.
const AUTH0_ISSUER = "https://dev-hylq74bzm8olb6i.us.auth0.com/";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const deployed = process.argv.includes("--deployed");
const [baseArg, orgId, domain] = args;

if (!baseArg || !orgId || !domain) {
  console.error("Usage: npm run sso:register -- <baseUrl> <orgId> <emailDomain> [--deployed]");
  process.exit(1);
}
const base = new URL(baseArg);
const local = base.hostname === "localhost" || base.hostname === "127.0.0.1";
// The deployed server is real: registering there needs saying so on purpose.
if (!local && !deployed) {
  console.error(`${base.origin} is not localhost. Add --deployed to register the provider on the deployed server on purpose.`);
  process.exit(1);
}
if (!/^[A-Za-z0-9_-]{1,100}$/.test(orgId)) {
  console.error("That doesn't look like a Better Auth organization id.");
  process.exit(1);
}
if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) {
  console.error("Give the email domain alone, like acme-retail.example (no @, no https://).");
  process.exit(1);
}

const clientId = process.env.CLIENT_ID_AUTH0;
const clientSecret = process.env.CLIENT_SECRET_AUTH0;
if (!clientId || !clientSecret) {
  console.error("CLIENT_ID_AUTH0 and CLIENT_SECRET_AUTH0 must be set in .env (the Auth0 application's Settings tab).");
  process.exit(1);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const email = process.env.SSO_ADMIN_EMAIL ?? (await rl.question("Company admin's email: "));
const password = process.env.SSO_ADMIN_PASSWORD ?? (await rl.question("Their password (shown as you type; this is a dev account): "));
rl.close();

// Better Auth checks the Origin header on every state-changing request.
const headers = { "content-type": "application/json", accept: "application/json", origin: base.origin };

// 1. Sign in as the admin and keep the session cookie.
const signIn = await fetch(new URL("/api/auth/sign-in/email", base), {
  method: "POST",
  headers,
  body: JSON.stringify({ email, password }),
});
if (!signIn.ok) {
  console.error(`Sign-in failed (${signIn.status}). Check the email and password, and that this user is the company's admin.`);
  process.exit(1);
}
const cookie = signIn.headers
  .getSetCookie()
  .map((line) => line.split(";")[0])
  .join("; ");

// 2. Register Auth0 for the company. The server checks that this user is an
// admin of organizationId before it stores anything.
const register = await fetch(new URL("/api/auth/sso/register", base), {
  method: "POST",
  headers: { ...headers, cookie },
  body: JSON.stringify({
    providerId: PROVIDER_ID,
    issuer: AUTH0_ISSUER,
    domain,
    organizationId: orgId,
    oidcConfig: {
      clientId,
      clientSecret,
      scopes: ["openid", "email", "profile"],
    },
  }),
});

const text = await register.text();
if (!register.ok) {
  // The server's error message never contains the client secret.
  console.error(`Registration failed (${register.status}): ${text.slice(0, 300)}`);
  process.exit(1);
}
console.log(`Registered provider ${PROVIDER_ID} for company ${orgId}, email domain ${domain}, at ${base.origin}.`);
console.log("Next: verify the domain (see NOTES.md), then sign in through Claude with an Auth0 user of that domain.");
