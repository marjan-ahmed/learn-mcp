import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll } from "vitest";
import { createTestUser } from "./auth";
import { useToken } from "./mcp";

// Runs before every test file: give the local D1 database the auth tables
// (the same migrations the real database gets), then sign in one default
// admin, whose token the MCP helpers in test/mcp.ts send on every request.
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const user = await createTestUser("admin");
  useToken(user.token);
});
