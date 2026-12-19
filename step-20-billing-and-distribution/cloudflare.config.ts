import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's configuration, for the Cloudflare CLI (cf). Build settings that
// used to live beside it (the zod alias and .md as text) are in vite.shared.ts.
// The Worker was renamed from learn-mcp-step-20 to stockroom-sales, because the
// Claude directory rejects an address that looks like a test system. Its queues,
// Workflow and database keep the step's name: they hold the step's data.
const name = "stockroom-sales";
const resources = "learn-mcp-step-20";

// Step 20 runs one deployed stage, production, on the second Cloudflare account
// (step 18's staging stage is not copied: the free plan's 10 Hyperdrive configs
// are all in use, and so is the enterprise company's dedicated database).
//   production   stockroom-sales            npm run deploy
//   development  local only (npm run dev); D1, KV, queues and Durable Objects
//                are simulated, and Neon is the branch named in .env
// "test" (vitest) is simulated too, under the production names the tests expect.
type Stage = {
  name: string;
  d1: { name: string; id: string };
  kv: string;
  hyperdrive: string;
};

const production: Stage = {
  name,
  d1: { name: "learn-mcp-step-20-auth", id: "ad58c635-745b-4b20-b20c-c2edb4f8def1" },
  kv: "8bbdb58d89a04aaca3a8798ae7655e33",
  // Hyperdrive config learn-mcp-step-20: Neon project learn-mcp-3, branch
  // step-20, database stockroom, as stockroom_app, query caching OFF.
  hyperdrive: "e912c273f85d4b77827a9d7e2bfbd931",
};

function stageFor(mode: string | undefined): Stage {
  switch (mode) {
    case "production":
    case "development":
    case "test":
    case undefined: // cf's API commands, e.g. `cf workers types`
      return production;
    default:
      // A typo (or step 18's old --mode staging) must not quietly deploy production.
      throw new Error(`Unknown mode "${mode}". Use development or production.`);
  }
}

// `mode` is "development" under `npm run dev`, "test" under vitest, and
// "production" for a build or deploy unless --mode says otherwise.
export default defineConfig(({ mode }) => {
  const local = mode === "development";
  const stage = stageFor(mode);
  const { name } = stage;
  // The bulk order import queue and its dead-letter queue. The step number is in
  // both names on purpose: a queue has exactly one consumer, so if a later step copied
  // this config with the same names, a later step's Worker would take step 15's
  // messages. Create both before the first deploy:
  //   npx cf queues create <worker>-order-imports
  //   npx cf queues create <worker>-order-imports-dlq
  const orderImportsQueue = `${resources}-order-imports`;
  const orderImportsDlq = `${orderImportsQueue}-dlq`;

  // Step 15: the events queue and its dead-letter queue (src/events/). The tools
  // publish "this outbox row is new" here after their transaction commits; the
  // consumer fans each event out to the company's webhook subscribers and
  // delivers it. Named after the step for the same reason as the import queues.
  // Create both before the first deploy:
  //   npx cf queues create --queue-name <worker>-events
  //   npx cf queues create --queue-name <worker>-events-dlq
  const eventsQueue = `${resources}-events`;
  const eventsDlq = `${eventsQueue}-dlq`;

  // The sales report Workflow (step 13). Named after the step for the same reason
  // as the queues: two Workers must never share one.
  const salesReportWorkflow = `${resources}-sales-report`;
  return {
    worker: {
      name,
      entrypoint,
      // Today's date in UTC. No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
      compatibilityDate: "2026-12-18",
      // fetch() goes out over the public internet even to a Worker on this same
      // account. Without it, our SSO plugin could not reach Acme ID (the test
      // company sign-in in step-04-auth/dev/acme-idp, also on workers.dev):
      // Cloudflare answers same-account workers.dev requests from a Worker with a 404.
      compatibilityFlags: ["global_fetch_strictly_public"],
      // Step 17: Workers Logs (our JSON lines, queryable by field) and traces
      // (automatic spans plus ours from src/observability.ts), both stored by
      // Cloudflare and kept for every request. At real traffic, lower the
      // sampling rates (0.1 keeps one request in ten) to stay in the free quota.
      observability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: true, headSamplingRate: 1 },
        traces: { enabled: true, headSamplingRate: 1 },
      },

      // The classes this Worker exports to Cloudflare. UserState keeps one user's
      // state (src/state/user-state.ts) in the object's own SQLite storage. This
      // entry replaces Wrangler's "migrations" list.
      exports: {
        UserState: exports.durableObject({ storage: "sqlite" }),
        // Step 15: one object per company (named org:<orgId>:events) holding
        // that company's webhook subscriptions and what was already delivered
        // to each (src/events/company-events.ts). Why per company and not per
        // user: NOTES.md.
        CompanyEvents: exports.durableObject({ storage: "sqlite" }),
        // Step 20: one object per company, named org:<orgId>, counting the
        // month's tool calls, reports and imported rows against the plan
        // (src/billing/usage.ts).
        CompanyUsage: exports.durableObject({ storage: "sqlite" }),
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
        // Step 16: the HMAC key that seals a destructive tool's confirmation
        // (requestState, or the fallback confirmation_token; src/confirm.ts).
        // At least 32 bytes, separate from BETTER_AUTH_SECRET so rotating one
        // never touches the other. .dev.vars locally; when deployed
        // `npx cf workers secrets update CONFIRM_STATE_KEY` (you run that one).
        CONFIRM_STATE_KEY: bindings.secret(),
        // Step 20: Stripe, test mode only (src/billing/stripe.ts). A restricted
        // key for Checkout, and the signing secret of the /stripe/webhook
        // endpoint. .dev.vars locally; when deployed you run
        // `npx cf workers secrets update <NAME>` and paste each value.
        STRIPE_SECRET_KEY: bindings.secret(),
        STRIPE_WEBHOOK_SECRET: bindings.secret(),
        // Company identity providers Stockroom has approved for single sign-on
        // (OIDC discovery), comma-separated https origins:
        //   - Acme ID, the pretend company IdP in step-04-auth/dev/acme-idp (step 4's
        //     test IdP, not a step 16 resource: step 16 reuses it).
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
        //                npx cf d1 migrations apply ad58c635-745b-4b20-b20c-c2edb4f8def1 --dir db/d1-auth --local
        //   db/neon    = business tables (Postgres), applied with `npm run db:migrate`.
        DB: bindings.d1(stage.d1),

        // Per-company settings cache. The key is always built by tenantKey()
        // (src/tenant/names.ts). The Neon row is the source of truth.
        SETTINGS: bindings.kv({ id: stage.kv }),

        // The sales database (Neon project learn-mcp-3, branch step-20) through Hyperdrive. The config
        // logs in as stockroom_app (no BYPASSRLS; db/neon/0006) with query caching
        // OFF: its cache can't see which company a transaction set (book lesson 19.9).
        // No connection string here. Locally, `npm run dev` and the tests use
        // CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE from the
        // git-ignored .env file.
        HYPERDRIVE: bindings.hyperdrive({ id: stage.hyperdrive }),
        // Tests only: the enterprise company's dedicated database, so the tenant
        // router and the cross-tenant suites run. Vitest gives it a local address
        // (.env, or CI's second database); the id is never used. The deployed
        // Worker has no enterprise database, and the router refuses one clearly.
        ...(mode === "test" ? { HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "test-only" }) } : {}),

        // Per-user state (step 11). Reached only through userState()
        // (src/state/user-state.ts), which names the object from the verified
        // company and user.
        USER_STATE: bindings.durableObject({ worker: name, exportName: "UserState" }),
        // Step 15: reached only through companyEvents() (src/events/company-events.ts),
        // which names the object from the verified company, never from input.
        COMPANY_EVENTS: bindings.durableObject({ worker: name, exportName: "CompanyEvents" }),
        // Step 20: reached only through companyUsage() (src/billing/usage.ts).
        COMPANY_USAGE: bindings.durableObject({ worker: name, exportName: "CompanyUsage" }),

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
        // PRODUCER side of the events queue (step 15). publishEvents() and the
        // relay send here; every message carries the tenant envelope and an
        // outbox event ID, never the event data itself.
        EVENTS: bindings.queue({ name: eventsQueue }),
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
        // Step 15: the events queue's consumer. A publish message fans out into
        // one deliver message per webhook subscription; a deliver message is
        // one signed POST. A failed POST is retried 4 more times with a growing
        // delay set by the handler (about 30 s, 1, 2 and 4 min: inside the
        // extension's "3 to 5 attempts over at most 10 to 15 minutes"), then
        // goes to the dead-letter queue.
        triggers.queue({
          name: eventsQueue,
          maxBatchSize: 10,
          maxBatchTimeout: 5,
          maxRetries: 4,
          retryDelay: 30,
          deadLetterQueue: eventsDlq,
          // Deliveries are independent POSTs to other people's servers, so a few
          // calls at once keep one slow webhook from holding up the rest.
          maxConcurrency: 5,
        }),
        // Its dead-letter queue: records the give-up on the subscription, so a
        // webhook that keeps failing is visible and eventually paused.
        triggers.queue({
          name: eventsDlq,
          maxBatchSize: 10,
          maxBatchTimeout: 5,
          maxRetries: 3,
          retryDelay: 30,
        }),
        // Step 15: every hour (every minute until step 20), the outbox relay (src/events/relay.ts) re-sends
        // events whose publish after the commit failed, and deletes events past
        // the 7-day retention. This is what makes "a failed send after the
        // commit never loses an event" true. Hourly, because a query every minute
        // keeps the Neon compute awake all day and uses up the Free plan's 100
        // CU-hours a month; the cost is that a failed send waits up to an hour or so.
        triggers.scheduled({ schedule: "0 * * * *" }),
      ],
    },
  };
});
