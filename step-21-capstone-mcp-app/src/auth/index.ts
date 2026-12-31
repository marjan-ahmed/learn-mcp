import { betterAuth } from "better-auth";
import { env } from "cloudflare:workers";
import { buildAuthOptions } from "./options";

// The one Better Auth instance for this Worker.
//   - DB is the learn-mcp-step-21-auth D1 database (cloudflare.config.ts)
//   - BETTER_AUTH_URL is a plain variable (cloudflare.config.ts, localhost under `npm run dev`)
//   - BETTER_AUTH_SECRET is a secret (.dev.vars locally, `cf workers secrets update` when deployed)
//   - GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are secrets, from Google Cloud
//   - ALLOW_DCR is optional and belongs only in .dev.vars (see dcrForLocalDev)
//
// It is created on the first request, not when the Worker starts. As it starts,
// Better Auth writes this server's /mcp resource to D1, and Workers allows no
// I/O at startup (outside a request), which logged a harmless "could not seed
// `resources` at startup" error. Created inside a request, that write just
// works. After that the same instance serves every request: it holds no
// request data, only its config.

// Dynamic Client Registration, only so the MCP Inspector can sign in during
// `npm run dev`. Both conditions must hold: ALLOW_DCR=true (set in .dev.vars,
// which is never deployed) AND the server runs on localhost. So even if
// ALLOW_DCR were set on the deployed Worker by mistake, DCR stays off there.
export function shouldAllowDcr(allowDcr: string | undefined, baseURL: string): boolean {
  const host = new URL(baseURL).hostname;
  return allowDcr === "true" && (host === "localhost" || host === "127.0.0.1");
}

function dcrForLocalDev(): boolean {
  // ALLOW_DCR isn't in cloudflare.config.ts on purpose, so it isn't in the Env type.
  return shouldAllowDcr((env as unknown as { ALLOW_DCR?: string }).ALLOW_DCR, env.BETTER_AUTH_URL);
}

function createAuth() {
  return betterAuth(
    buildAuthOptions({
      database: env.DB,
      secret: env.BETTER_AUTH_SECRET,
      baseURL: env.BETTER_AUTH_URL,
      google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
      allowDynamicClientRegistration: dcrForLocalDev(),
    }),
  );
}

// The sign-in page offers Google only when both halves of the setup are there.
export function googleEnabled(): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

let instance: ReturnType<typeof createAuth> | undefined;

// Call this from inside a request handler, never at the top of a module.
export function getAuth() {
  instance ??= createAuth();
  return instance;
}

// A new instance for one sign-in request. The CIMD plugin keeps the fetch of an
// AI app's client document in memory and lets a second sign-in wait on the
// first one's fetch. On Workers one request can't wait on another's I/O, and a
// canceled sign-in left a dead fetch there: every later sign-in for that app
// joined it and failed with a 500 until the Worker restarted (Claude, 31 Dec
// 2026). Sign-ins are rare, so each gets its own instance and shares nothing.
export function authForSignIn() {
  return createAuth();
}
