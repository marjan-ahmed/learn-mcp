import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's configuration, for the Cloudflare CLI (cf). Build settings that
// used to live beside it (the zod alias and .md as text) are in vite.shared.ts.
const name = "learn-mcp-step-14";

// The bulk order import queue and its dead-letter queue. The step number is in
// both names on purpose: a queue has exactly one consumer, so if a later step copied
// this config with the same names, a later step's Worker would take step 14's
// messages. Create both before the first deploy:
//   npx cf queues create learn-mcp-step-14-order-imports
//   npx cf queues create learn-mcp-step-14-order-imports-dlq
const orderImportsQueue = `${name}-order-imports`;
const orderImportsDlq = `${orderImportsQueue}-dlq`;

// The sales report Workflow (step 13). Named after the step for the same reason
// as the queues: two Workers must never share one.
const salesReportWorkflow = `${name}-sales-report`;

// `mode` is "development" under `npm run dev`, "production" for a build or a
// deploy, and "test" under vitest.
export default defineConfig(({ mode }) => {
  const local = mode === "development";
  return {
    worker: {
      name,
      entrypoint,
      // Today's date in UTC. No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
      compatibilityDate: "2026-12-11",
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
        // generate_sales_report (src/reports/workflow.ts). Deploying this Worker
        // creates the Workflow; there is nothing to create beforehand.
        SalesReportWorkflow: exports.workflow({ name: salesReportWorkflow }),
      },

      env: {
        // Where this Worker is served. Better Auth uses it as its base URL and token
        // issuer, and ${BETTER_AUTH_URL}/mcp is the token audience. Not a secret.
        // cf does not let .dev.vars override a text variable, so the local URL is
        // chosen here (vite.config.ts serves port 8787).
        BETTER_AUTH_URL: bindings.text(local ? "http://localhost:8787" : `https://${name}.marjan-ahmed.workers.dev`),
        // Only in `npm run dev`: lets .dev.vars turn on Dynamic Client Registration
        // for the MCP Inspector (src/auth/index.ts). The deployed Worker never has it.
        ...(local ? { ALLOW_DCR: bindings.secret() } : {}),
        // A secret, so no value here: .dev.vars locally, and when deployed
        // `npx cf workers secrets update BETTER_AUTH_SECRET` (you run that one).
        BETTER_AUTH_SECRET: bindings.secret(),
        // Company identity providers Stockroom has approved for single sign-on
        // (OIDC discovery), comma-separated https origins:
        //   - Acme ID, the pretend company IdP in step-04-auth/dev/acme-idp (step 4's
        //     test IdP, not a step 14 resource: step 14 reuses it).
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
        //                npx cf d1 migrations apply 5afa43b1-664e-4cb9-865f-497592f6a713 --dir db/d1-auth --local
        //   db/neon    = business tables (Postgres), applied with `npm run db:migrate`.
        DB: bindings.d1({ name: "learn-mcp-step-14-auth", id: "5afa43b1-664e-4cb9-865f-497592f6a713" }),

        // Per-company settings cache. The key is always built by tenantKey()
        // (src/tenant/names.ts). The Neon row is the source of truth.
        SETTINGS: bindings.kv({ id: "f775ad5e4b294cadbbbcd02669ebea9f" }),

        // The sales database (Neon project learn-mcp-2, branch step-14) through Hyperdrive. The config
        // logs in as stockroom_app (no BYPASSRLS; db/neon/0006) with query caching
        // OFF: its cache can't see which company a transaction set (book lesson 19.9).
        // No connection string here. Locally, `npm run dev` and the tests use
        // CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE from the
        // git-ignored .env file.
        HYPERDRIVE: bindings.hyperdrive({ id: "4bcf2e705810465ab3741c04b3eaf5ff" }),
        // The enterprise company's own database (Neon project learn-mcp-2, branch step-14-enterprise),
        // logged in as stockroom_app. Named by the tenants table row (src/db/client.ts).
        HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "e1f75fa106e04e3ca25bf84a4d64226e" }),

        // Per-user state (step 11). Reached only through userState()
        // (src/state/user-state.ts), which names the object from the verified
        // company and user.
        USER_STATE: bindings.durableObject({ worker: name, exportName: "UserState" }),

        // How the server starts and looks up report runs (step 13). The tools
        // that use it call env.SALES_REPORT.create(...) and .get(id).
        SALES_REPORT: bindings.workflow({ name: salesReportWorkflow, worker: name, exportName: "SalesReportWorkflow" }),

        // bge-m3 on Workers AI (book lessons 19.13 to 19.16). There is no local
        // simulator, so dev reaches the real model; the tests turn that off.
        AI: bindings.ai({ dev: { remote: true } }),

        // PRODUCER side of the import queue (step 12). bulk_import_orders calls
        // env.ORDER_IMPORTS.sendBatch(...) and answers straight away; nothing
        // else in the server sends to it. Each message carries the step 7
        // tenant envelope, never a company from the CSV.
        ORDER_IMPORTS: bindings.queue({ name: orderImportsQueue }),
      },

      // CONSUMER side: Cloudflare calls this same Worker's queue() handler with
      // batches from the import queue. One Worker plays both roles, so the
      // consumer shares the server's tenant module, database code and RLS.
      triggers: [
        triggers.queue({
          name: orderImportsQueue,
          // Up to 10 messages per call. Each message holds about 50 CSV rows,
          // so one call writes up to ~500 rows: few Neon round trips, and well
          // inside the consumer's CPU and wall-time limits. (Default 10, max 100.)
          maxBatchSize: 10,
          // Don't hold a half-full batch longer than 5 s, so a small import
          // starts almost at once. (Default 5, max 60.)
          maxBatchTimeout: 5,
          // A message that fails is tried 3 more times, then moved to the
          // dead-letter queue instead of being deleted. Only passing failures
          // (Neon or Hyperdrive unreachable) are retried; bad rows are recorded
          // and acked, because a retry would fail the same way.
          maxRetries: 3,
          // Wait 30 s before a retry, so a Neon compute that was asleep or a
          // dropped connection has time to come back. (The handler can ask for
          // longer with msg.retry({ delaySeconds }).)
          retryDelay: 30,
          // Messages that used up their retries go here, for the dead-letter
          // consumer (prompt 5) to mark their rows failed, so the import still
          // finishes instead of waiting forever.
          deadLetterQueue: orderImportsDlq,
          // At most 2 consumer calls at once. Saving orders takes a per-company
          // lock for the next order number anyway, so more parallel calls would
          // mostly wait on each other and hold extra database connections.
          maxConcurrency: 2,
        }),
        // The dead-letter queue's own consumer: marks the rows of a message that
        // ran out of retries as failed, so its import still finishes. With no
        // consumer the messages would sit there for 4 days and then be deleted.
        triggers.queue({
          name: orderImportsDlq,
          maxBatchSize: 10,
          maxBatchTimeout: 5,
          maxRetries: 3,
          retryDelay: 30,
        }),
      ],
    },
  };
});
