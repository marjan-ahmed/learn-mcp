import { env } from "cloudflare:workers";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { ORG_CLAIM } from "./claims";

// Who is calling: the identity half of the tenant context. The tenant module
// (src/tenant) calls this and adds the tier and request ID; handlers call
// getTenant() instead, so they get the whole context. Tools never take a user
// or company as an argument.

export const RoleSchema = z.enum(["admin", "member"]);
export type Role = z.infer<typeof RoleSchema>;

export const CallerSchema = z.object({
  // The signed-in user (the token's `sub`).
  userId: z.string().min(1),
  // The company they chose when they connected (our namespaced token claim).
  orgId: z.string().min(1),
  // Their role in that company right now, read from D1 on this request.
  role: RoleSchema,
});
export type Caller = z.infer<typeof CallerSchema>;

// Why a request was refused after its token checked out.
export type CallerRefusal = { status: 403; message: string };

// Turns a verified access token into a Caller. The token proves who the user
// is and which company they connected with. The role is NOT taken from the
// token: it is looked up in the membership table on every request, so a user
// who is removed or demoted loses that access on their very next call, even
// with a token that is still valid for an hour.
export async function resolveCaller(claims: JWTPayload): Promise<Caller | CallerRefusal> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];
  if (typeof userId !== "string" || userId === "" || typeof orgId !== "string" || orgId === "") {
    return { status: 403, message: "This token doesn't say which user and company it is for. Reconnect the server to sign in again." };
  }

  const row = await env.DB.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ? LIMIT 1")
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) {
    return { status: 403, message: "You are no longer a member of this company. Ask its admin to add you again." };
  }

  const role = RoleSchema.safeParse(row.role);
  if (!role.success) {
    return { status: 403, message: `Your role in this company (${row.role}) has no access to this server.` };
  }
  return { userId, orgId, role: role.data };
}

// The caller's role in a company RIGHT NOW, or null if they are not a member.
// resolveCaller does this for a request with a token; background work (the
// queue consumer) has no token, so it asks again with the user and company
// from its message's tenant envelope, right before it writes.
export async function currentRole(userId: string, orgId: string): Promise<Role | null> {
  const row = await env.DB.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ? LIMIT 1")
    .bind(userId, orgId)
    .first<{ role: string }>();
  const role = RoleSchema.safeParse(row?.role);
  return role.success ? role.data : null;
}
