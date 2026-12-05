import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the Workers runtime (workerd), using the same
// wrangler.jsonc as the deployed Worker, with a local KV store for NOTES and a
// local D1 database for DB.
export default defineConfig(async () => {
  // The auth tables, read here in Node and applied in test/setup.ts.
  const migrations = await readD1Migrations("./migrations");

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
