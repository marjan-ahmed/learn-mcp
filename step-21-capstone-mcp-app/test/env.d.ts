import type { D1Migration } from "cloudflare:test";

// Bindings that exist only in tests (set in vitest.config.ts).
declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      // The OWNER's connection string for the dev branch (.env.migrations).
      // Tests only: to inspect roles from outside, never used by the Worker.
      TEST_OWNER_DATABASE_URL: string;
    }
  }
}

export {};
