import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Runs the tests inside the Workers runtime (workerd), using the same
// wrangler.jsonc as the deployed Worker, with a local D1 database for DB and
// the real Neon dev branches for the sales data.
export default defineConfig(async () => {
  // The D1 sign-in tables (db/d1-auth), read here in Node and applied in test/setup.ts.
  const migrations = await readD1Migrations("./db/d1-auth");

  // The database tests run against real databases, not mocks: the Neon
  // step-07-dev branch and, from step 7, an enterprise company's own database.
  // Two git-ignored files (see .env.example):
  //   .env             CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
  //                    and ..._HYPERDRIVE_ENTERPRISE, stockroom_app on each
  //                    database. Wrangler reads these names to give each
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
            TEST_ENTERPRISE_OWNER_DATABASE_URL: enterpriseOwnerUrls[0] ?? "",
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
