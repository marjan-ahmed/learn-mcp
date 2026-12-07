import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Runs the tests inside the Workers runtime (workerd), using the same
// wrangler.jsonc as the deployed Worker, with a local D1 database for DB and
// the real Neon dev branch for the sales data.
export default defineConfig(async () => {
  // The D1 sign-in tables (db/d1-auth), read here in Node and applied in test/setup.ts.
  const migrations = await readD1Migrations("./db/d1-auth");

  // The database tests run against a real database, not a mock: the Neon
  // step-06-dev branch. Two git-ignored files (see .env.example):
  //   .env             CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE,
  //                    stockroom_app on step-06-dev. Wrangler reads this name
  //                    to give the HYPERDRIVE binding a local address, so the
  //                    tests reach Neon exactly the way the Worker does.
  //   .env.migrations  DATABASE_URL, the OWNER on step-06-dev, for the
  //                    migration scripts and for tests that inspect roles.
  // A variable already set in the shell wins. Values are never printed.
  const readEnvFile = (path: string): Record<string, string | undefined> =>
    existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};
  const dotEnv = readEnvFile(".env");
  const migrationsEnv = readEnvFile(".env.migrations");
  const HYPERDRIVE_LOCAL = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
  process.env[HYPERDRIVE_LOCAL] ??= dotEnv[HYPERDRIVE_LOCAL];
  const ownerUrl = process.env.TEST_OWNER_DATABASE_URL ?? migrationsEnv.DATABASE_URL ?? "";

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            // Fixed test values, so the tests never depend on anyone's .dev.vars.
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-000000",
            BETTER_AUTH_URL: "http://localhost:8787",
            // .dev.vars may turn on DCR for the Inspector; the tests check the deployed setting.
            ALLOW_DCR: "false",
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
      testTimeout: 30_000,
      hookTimeout: 30_000,
      // Run one test file at a time. Each file starts its own Workers runtime
      // with the whole Worker, Better Auth included; five at once starved this
      // laptop and every file's first request timed out. One at a time, all
      // pass in about a minute.
      maxWorkers: 1,
    },
  };
});
