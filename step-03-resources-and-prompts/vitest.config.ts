import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the Workers runtime (workerd), using the same
// wrangler.jsonc as the deployed Worker, with a local KV store for NOTES.
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
  test: {
    // The first test starts the Workers runtime, which took just over the
    // default 5 seconds once on Windows. 15 seconds leaves room for that.
    testTimeout: 15_000,
  },
});
