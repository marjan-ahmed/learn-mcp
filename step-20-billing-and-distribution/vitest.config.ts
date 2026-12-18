import { markdownAsText, workerResolve } from "./vite.shared.ts";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Runs the tests inside the Workers runtime (workerd), using the same
// cloudflare.config.ts as the deployed Worker, with a local D1 database for DB and
// the real Neon dev branches for the sales data.
export default defineConfig(async () => {
  // The D1 sign-in tables (db/d1-auth), read here in Node and applied in test/setup.ts.
  const migrations = await readD1Migrations("./db/d1-auth");

  // The database tests run against real databases, not mocks: the Neon
  // step-20 branch and, from step 7, an enterprise company's own database.
  // Two git-ignored files (see .env.example):
  //   .env             CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
  //                    and ..._HYPERDRIVE_ENTERPRISE, stockroom_app on each
  //                    database. The test runtime reads these names to give each
  //                    Hyperdrive binding a local address, so the tests reach
  //                    Neon exactly the way the Worker does.
  //   .env.migrations  DATABASE_URL and ENTERPRISE_DATABASE_URLS, the OWNERS,
  //                    for the migration scripts and for tests that inspect
  //                    roles or the tenants registry.
  // A variable already set in the shell wins. Values are never printed.
  const readEnvFile = (path: string): Record<string, string | undefined> =>
    existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};
  const dotEnv = readEnvFile(".env");
  const migrationsEnv = readEnvFile(".env.migrations");
  const HYPERDRIVE_LOCAL = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
  const HYPERDRIVE_ENTERPRISE_LOCAL = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE";
  // Only set a variable that has a value: assigning undefined would put the
  // literal string "undefined" into the environment and turn a missing
  // enterprise database into a confusing connection error instead of a skip.
  for (const name of [HYPERDRIVE_LOCAL, HYPERDRIVE_ENTERPRISE_LOCAL]) {
    const value = process.env[name] ?? dotEnv[name];
    if (value) process.env[name] = value;
  }
   const ownerUrl = process.env.TEST_OWNER_DATABASE_URL ?? migrationsEnv.DATABASE_URL ?? "";
  // The first enterprise owner URL: the local/integration tests use one
  // dedicated database, which is enough to prove the router picks it.
  const enterpriseOwnerUrls = (process.env.TEST_ENTERPRISE_OWNER_DATABASE_URL ?? migrationsEnv.ENTERPRISE_DATABASE_URLS ?? migrationsEnv.ENTERPRISE_DATABASE_URL ?? "")
    .split(",")
    .map((url) => url.trim())
    .filter((url) => url !== "");

  // Demo company org IDs for retrieval evals. Set in .env.migrations or shell.
  const blueHarborOrgId = process.env.BLUE_HARBOR_ORG_ID ?? migrationsEnv.BLUE_HARBOR_ORG_ID ?? "";
  const kestrelOrgId = process.env.KESTREL_ORG_ID ?? migrationsEnv.KESTREL_ORG_ID ?? "";

  // Which embedder the retrieval eval runs with. The default is the
  // deterministic stand-in, so `npm test` and CI never touch the network or
  // need a Cloudflare login (the rule from prompt 4). Asking for the real
  // model by name - `EMBEDDER=workers-ai npm run eval:retrieval` - is the one
  // run that reaches Cloudflare, and needs wrangler to be logged in.
  const embedder = process.env.EMBEDDER === "workers-ai" ? "workers-ai" : "test";

  return {
    resolve: workerResolve,
    plugins: [
      markdownAsText(),
      cloudflareTest({
        // By default no binding may reach out to Cloudflare during a test run.
        // Workers AI has no local simulator, so with remote bindings off the AI
        // binding is simply unavailable in tests - exactly what we want: every
        // test and CI run uses the deterministic test embedder set below, needs
        // no network and no Cloudflare login, and measures this server's
        // plumbing rather than the model's mood on the day.
        //
        // The retrieval eval is the single exception, and only when it asks for
        // the real model by name (EMBEDDER=workers-ai, see above). CI never
        // sets it, so the gate stays offline.
        remoteBindings: embedder === "workers-ai",
        config: true,
        miniflare: {
          bindings: {
            // Fixed test values, so the tests never depend on anyone's .dev.vars.
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-000000",
            BETTER_AUTH_URL: "http://localhost:8787",
            // Step 16: a fixed test key for sealing confirmations (src/confirm.ts).
            CONFIRM_STATE_KEY: "test-only-confirm-state-key-not-used-anywhere-0000",
            // Step 20: fixed fakes. The tests stand in for Stripe and never call it.
            STRIPE_SECRET_KEY: "rk_test_vitest",
            STRIPE_WEBHOOK_SECRET: "whsec_vitest",
            // .dev.vars may turn on DCR for the Inspector; the tests check the deployed setting.
            ALLOW_DCR: "false",
            // Overrides cloudflare.config.ts's EMBEDDER var: the tests embed with the
            // deterministic stand-in (src/embed.ts), never with bge-m3 - unless
            // the retrieval eval asked for the real model by name.
            EMBEDDER: embedder,
            TEST_MIGRATIONS: migrations,
            TEST_OWNER_DATABASE_URL: ownerUrl,
            TEST_ENTERPRISE_OWNER_DATABASE_URL: enterpriseOwnerUrls[0] ?? "",
            BLUE_HARBOR_ORG_ID: blueHarborOrgId,
            KESTREL_ORG_ID: kestrelOrgId,
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/setup.ts"],
      // The first test in each file starts the Workers runtime and loads the whole
      // Worker. On Windows that took 15 to 17 seconds right after a fresh
      // npm install, just over step 3's 15 seconds, so allow 30.
      testTimeout: 120_000,
      hookTimeout: 120_000,
      // Run one test file at a time. Each file starts its own Workers runtime
      // with the whole Worker, Better Auth included; five at once starved this
      // laptop and every file's first request timed out. One at a time, all
      // pass in about a minute.
      maxWorkers: 1,
    },
  };
});
