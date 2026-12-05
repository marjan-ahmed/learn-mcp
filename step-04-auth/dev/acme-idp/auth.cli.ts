// For `npx auth generate` only: the same options as the Worker, with an
// in-memory SQLite database, so the generated schema matches the running config.
import { betterAuth } from "better-auth";
import { DatabaseSync } from "node:sqlite";
import { buildAcmeOptions } from "./src/options";

export const auth = betterAuth(
  buildAcmeOptions({
    database: new DatabaseSync(":memory:"),
    secret: "only-used-to-generate-the-schema-0000000000",
    baseURL: "http://localhost:8795",
    emailDomain: "acme.test",
  }),
);
