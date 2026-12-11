import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's configuration, for the Cloudflare CLI (cf). Build settings that
// used to live beside it (the zod alias and .md as text) are in vite.shared.ts.
const name = "learn-mcp-step-11";

// `mode` is "development" under `npm run dev`, "production" for a build or a
// deploy, and "test" under vitest.
export default defineConfig(({ mode }) => {
  const local = mode === "development";
  return {
    worker: {
      name,
      entrypoint,
      // Today's date in UTC. No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
      compatibilityDate: "2026-12-10",
      // fetch() goes out over the public internet even to a Worker on this same
      // account. Without it, our SSO plugin could not reach Acme ID (the test
      // company sign-in in step-04-auth/dev/acme-idp, also on workers.dev):
      // Cloudflare answers same-account workers.dev requests from a Worker with a 404.
      compatibilityFlags: ["global_fetch_strictly_public"],
      observability: { enabled: true },

      // The classes this Worker exports to Cloudflare. UserState keeps one user's
      // state (src/state/user-state.ts) in the object's own SQLite storage. This
      // entry replaces Wrangler's "migrations" list.
      exports: {
        UserState: exports.durableObject({ storage: "sqlite" }),
      },

      env: {
        // Where this Worker is served. Better Auth uses it as its base URL and token
        // issuer, and ${BETTER_AUTH_URL}/mcp is the token audience. Not a secret.
        // cf does not let .dev.vars override a text variable, so the local URL is
        // chosen here (vite.config.ts serves port 8787).
        BETTER_AUTH_URL: bindings.text(local ? "http://localhost:8787" : `https://${name}.marjanahmed-dev.workers.dev`),
        // Only in `npm run dev`: lets .dev.vars turn on Dynamic Client Registration
        // for the MCP Inspector (src/auth/index.ts). The deployed Worker never has it.
        ...(local ? { ALLOW_DCR: bindings.secret() } : {}),
        // A secret, so no value here: .dev.vars locally, and when deployed
        // `npx cf workers secrets update BETTER_AUTH_SECRET` (you run that one).
        BETTER_AUTH_SECRET: bindings.secret(),
        // Company identity providers Stockroom has approved for single sign-on
        // (OIDC discovery), comma-separated https origins:
        //   - Acme ID, the pretend company IdP in step-04-auth/dev/acme-idp (step 4's
        //     test IdP, not a step 11 resource: step 11 reuses it).
        //   - Auth0, standing in for the enterprise company's real IdP (step 7,
        //     prompt 6). Registered as provider "auth0-acme"; see
        //     scripts/register-sso-provider.ts.
        SSO_IDP_ORIGINS: bindings.text(
          "https://learn-mcp-step-04-acme-idp.marjanahmed-dev.workers.dev,https://dev-hylq74bzm8olb6i.us.auth0.com",
        ),
        // Which embedder turns text into vectors (src/embed.ts). "workers-ai" is
        // bge-m3 through the AI binding below; "test" is the deterministic stand-in
        // the tests use (vitest.config.ts).
        EMBEDDER: bindings.text("workers-ai"),

        // Better Auth's database: auth data only; business data is in Neon.
        // Two migration folders, never mixed up:
        //   db/d1-auth = sign-in tables (SQLite). cf takes the database ID and acts
        //                on the REMOTE database unless you add --local:
        //                npx cf d1 migrations apply df78fd17-b216-4a73-80ec-95bed47cc82f --dir db/d1-auth --local
        //   db/neon    = business tables (Postgres), applied with `npm run db:migrate`.
        DB: bindings.d1({ name: "learn-mcp-step-11-auth", id: "df78fd17-b216-4a73-80ec-95bed47cc82f" }),

        // Per-company settings cache. The key is always built by tenantKey()
        // (src/tenant/names.ts). The Neon row is the source of truth.
        SETTINGS: bindings.kv({ id: "12cf896d8ea744e3bc5b379b68936cff" }),

        // The sales database (Neon, branch step-11) through Hyperdrive. The config
        // logs in as stockroom_app (no BYPASSRLS; db/neon/0006) with query caching
        // OFF: its cache can't see which company a transaction set (book lesson 19.9).
        // No connection string here. Locally, `npm run dev` and the tests use
        // CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE from the
        // git-ignored .env file.
        // Step 11 has no enterprise tier (the Free plan allows 10 Hyperdrive
        // configs); a company marked enterprise fails closed (src/db/client.ts).
        HYPERDRIVE: bindings.hyperdrive({ id: "bf40202970ba4d1aaed72ae114305253" }),

        // Per-user state (step 11). Reached only through userState()
        // (src/state/user-state.ts), which names the object from the verified
        // company and user.
        USER_STATE: bindings.durableObject({ worker: name, exportName: "UserState" }),

        // bge-m3 on Workers AI (book lessons 19.13 to 19.16). There is no local
        // simulator, so dev reaches the real model; the tests turn that off.
        AI: bindings.ai({ dev: { remote: true } }),
      },
    },
  };
});
