import { env } from "cloudflare:workers";
import { getAuth } from "../src/auth";
import { ORG_CLAIM } from "../src/auth/claims";
import { grantPlan } from "./neon";

// Test users and tokens, without a browser.
//
// A real client gets its token through the full OAuth flow (sign-in page,
// consent page, code exchange). The tests skip the pages: they put a user,
// a company and a membership straight into the local D1 database, then sign
// an access token with the server's own signing key, with the same claims
// the OAuth flow puts in one. /mcp checks it exactly as it checks a real one.

export const RESOURCE = `${env.BETTER_AUTH_URL}/mcp`;
const ISSUER = `${env.BETTER_AUTH_URL}/api/auth`;

export type TestUser = { userId: string; orgId: string; token: string };

let counter = 0;

// Creates a user who belongs to a company with the given role.
// Pass orgId to add the user to an existing company instead of a new one.
//
// Step 20: a NEW company gets the Team plan unless a test asks for "free", so
// the older tests (hundreds of calls, reports, imports) don't run into the
// Free plan's limits. Billing tests pass "free" or "pro" on purpose. Joining an
// existing company (orgId given) never changes its plan.
export async function createTestUser(role: "admin" | "member" = "admin", orgId?: string, plan: "free" | "pro" | "team" = "team"): Promise<TestUser> {
  const newCompany = orgId === undefined;
  const n = `${Date.now().toString(36)}${counter++}`;
  const userId = `user_${n}`;
  const now = new Date().toISOString();
  const statements = [
    env.DB.prepare(
      `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 0, ?, ?)`,
    ).bind(userId, `Test ${n}`, `${userId}@example.com`, now, now),
  ];
  if (!orgId) {
    orgId = `org_${n}`;
    statements.push(
      env.DB.prepare(`INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`).bind(
        orgId,
        `Company ${n}`,
        `company-${n}`,
        now,
      ),
    );
  }
  statements.push(
    env.DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`).bind(
      `mem_${n}`,
      orgId,
      userId,
      role,
      now,
    ),
  );
  await env.DB.batch(statements);
  if (newCompany && plan !== "free") await grantPlan(orgId, plan);
  return { userId, orgId, token: await signAccessToken({ sub: userId, [ORG_CLAIM]: orgId }) };
}

// Signs a token like the OAuth server does. Override any claim to build a
// bad token (another audience, an expired one, no company...). The scope is
// the one the authorization server hands out by default (src/auth/options.ts):
// both of this server's scopes, so a normal test can call every tool. A test
// that wants a narrower token passes its own scope.
export async function signAccessToken(claims: Record<string, unknown> = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const { token } = await getAuth().api.signJWT({
    body: {
      payload: {
        iss: ISSUER,
        aud: RESOURCE,
        azp: "https://client.example.com/oauth/client.json",
        scope: "openid offline_access mcp:read mcp:write",
        iat: now,
        exp: now + 3600,
        ...claims,
      },
    },
  });
  return token;
}

export async function removeMember(userId: string, orgId: string): Promise<void> {
  await env.DB.prepare(`DELETE FROM member WHERE userId = ? AND organizationId = ?`).bind(userId, orgId).run();
}

export async function setRole(userId: string, orgId: string, role: string): Promise<void> {
  await env.DB.prepare(`UPDATE member SET role = ? WHERE userId = ? AND organizationId = ?`).bind(role, userId, orgId).run();
}
