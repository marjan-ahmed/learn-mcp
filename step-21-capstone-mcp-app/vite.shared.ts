import { createRequire } from "node:module";

// Build settings the Worker build (vite.config.ts) and the tests
// (vitest.config.ts) must share.

// Without this alias the Worker can die at startup with
// "ZodLazy is not a constructor": the MCP SDK builds schemas as it loads, before
// a lazily loaded Zod is ready. The CommonJS build is always loaded in full.
export const workerResolve = {
  alias: { "zod/v4": createRequire(import.meta.url).resolve("zod") },
};
