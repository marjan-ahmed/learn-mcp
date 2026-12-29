import { workerResolve } from "./vite.shared.ts";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Runs the tests inside the Workers runtime (workerd), using the same
// cloudflare.config.ts as the deployed Worker, with a local D1 database for DB and
// the real Neon dev branch for the learning records.
export default defineConfig(async () => {
  // The D1 sign-in tables (db/d1-auth), read here in Node and applied in test/setup.ts.
  const migrations = await readD1Migrations("./db/d1-auth");

  // The database tests run against the real Neon dev branch, not a mock. Two
  // git-ignored files (see .env.example):
  //   .env             gives the HYPERDRIVE binding a local address, as slate_app,
  //                    so the tests reach Neon exactly the way the Worker does.
  //   .env.migrations  DATABASE_URL, the OWNER, for setup and for looking at the
  //                    result from outside row-level security.
  // A variable already set in the shell wins. Values are never printed.
  const readEnvFile = (path: string): Record<string, string | undefined> =>
    existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};
  const HYPERDRIVE_LOCAL = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
  const local = process.env[HYPERDRIVE_LOCAL] ?? readEnvFile(".env")[HYPERDRIVE_LOCAL];
  if (local) process.env[HYPERDRIVE_LOCAL] = local;
  const ownerUrl = process.env.TEST_OWNER_DATABASE_URL ?? readEnvFile(".env.migrations").DATABASE_URL ?? "";

  return {
    resolve: workerResolve,
    plugins: [
      cloudflareTest({
        // No binding may reach out to Cloudflare during a test run, so the AI
        // binding is unavailable and the tests use the stand-in embedder.
        remoteBindings: false,
        config: true,
        miniflare: {
          bindings: {
            // Fixed test values, so the tests never depend on anyone's .dev.vars.
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-000000",
            BETTER_AUTH_URL: "http://localhost:8787",
            // A fixed test key for sealing confirmations (src/confirm.ts).
            CONFIRM_STATE_KEY: "test-only-confirm-state-key-not-used-anywhere-0000",
            // Fakes: the tests answer Google's side themselves.
            GOOGLE_CLIENT_ID: "test-google-client",
            GOOGLE_CLIENT_SECRET: "test-google-secret",
            // Fakes: test/safepay.ts answers Safepay's side.
            SAFEPAY_API_KEY: "sec_test-merchant",
            SAFEPAY_SECRET_KEY: "test-only-safepay-secret",
            SAFEPAY_WEBHOOK_SECRET: "test-only-safepay-webhook-secret",
            SAFEPAY_TESTERS: "",
            // .dev.vars may turn on DCR for the Inspector; the tests check the deployed setting.
            ALLOW_DCR: "false",
            EMBEDDER: "test",
            STORED_PAPERS: "on",
            TEST_MIGRATIONS: migrations,
            TEST_OWNER_DATABASE_URL: ownerUrl,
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
