import { betterAuth } from "better-auth";
import { DatabaseSync } from "node:sqlite";
import { buildAuthOptions } from "./src/auth/options";

// Used only by Better Auth's CLI, never by the Worker:
//   npx auth generate --config auth.cli.ts --output db/d1-auth/<file>.sql
// The CLI can't reach D1, and it can't load src/auth/index.ts (which imports
// cloudflare:workers), so it reads the same options here with an empty
// in-memory SQLite database. D1 is SQLite too, so the SQL it writes for that
// database is the full schema we apply to D1 with cf.
export const auth = betterAuth(
  buildAuthOptions({
    database: new DatabaseSync(":memory:"),
    secret: "cli-only-placeholder-not-a-real-secret-0000",
    baseURL: "http://localhost:8787",
    google: { clientId: "cli-only", clientSecret: "cli-only" },
  }),
);
