import { betterAuth } from "better-auth";
import { env } from "cloudflare:workers";
import { buildAuthOptions } from "./options";

// The one Better Auth instance for this Worker.
//   - DB is the learn-mcp-step-11-auth D1 database (cloudflare.config.ts)
//   - BETTER_AUTH_URL is a plain variable (cloudflare.config.ts, localhost under `npm run dev`)
//   - BETTER_AUTH_SECRET is a secret (.dev.vars locally, `cf workers secrets update` when deployed)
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

// SSO_IDP_ORIGINS (cloudflare.config.ts) lists the identity providers Stockroom has
// approved for OIDC discovery, comma-separated: "https://acme.okta.com,https://login.microsoftonline.com".
// Only exact https origins are kept; anything else is ignored.
export function trustedIdpOrigins(list: string | undefined): string[] {
  return (list ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => {
      try {
        const u = new URL(s);
        return u.protocol === "https:" && u.origin === s;
      } catch {
        return false;
      }
    });
}

function createAuth() {
  return betterAuth(
    buildAuthOptions({
      database: env.DB,
      secret: env.BETTER_AUTH_SECRET,
      baseURL: env.BETTER_AUTH_URL,
      allowDynamicClientRegistration: dcrForLocalDev(),
      trustedIdpOrigins: trustedIdpOrigins(env.SSO_IDP_ORIGINS),
      // The OAuth flow shows the company picker only to someone who belongs to
      // more than one company. The count is read from D1 on each authorization,
      // so a fresh invitation is seen on the very next connect.
      countCompanies: async (userId) => {
        const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM member WHERE userId = ?")
          .bind(userId)
          .first<{ n: number }>();
        return row?.n ?? 0;
      },
    }),
  );
}

let instance: ReturnType<typeof createAuth> | undefined;

// Call this from inside a request handler, never at the top of a module.
export function getAuth() {
  instance ??= createAuth();
  return instance;
}
