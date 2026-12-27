import { env } from "cloudflare:workers";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { ORG_CLAIM } from "./claims";
import { ROLES } from "./roles";

// Who is calling: the identity half of the tenant context. The tenant module
// (src/tenant) calls this; handlers call getTenant() instead. Tools never take
// a user or org as an argument.

export const RoleSchema = z.enum(ROLES);

export const CallerSchema = z.object({
  // The signed-in user (the token's `sub`).
  userId: z.string().min(1),
  // Their own org (our namespaced token claim).
  orgId: z.string().min(1),
  // Their role right now, read from D1 on this request.
  role: RoleSchema,
});
export type Caller = z.infer<typeof CallerSchema>;

// Why a request was refused after its token checked out.
export type CallerRefusal = { status: 403; message: string };

// Turns a verified access token into a Caller. The token proves who the user
// is and which org they connected with. The role is NOT taken from the token:
// it is looked up in the membership table on every request, so an account that
// is removed loses access on its very next call, even with a
// token that is still valid for an hour.
export async function resolveCaller(claims: JWTPayload): Promise<Caller | CallerRefusal> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];
  if (typeof userId !== "string" || userId === "" || typeof orgId !== "string" || orgId === "") {
    return { status: 403, message: "This token doesn't say which user it is for. Reconnect Slate to sign in again." };
  }

  const row = await env.DB.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ? LIMIT 1")
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) {
    return { status: 403, message: "This account no longer has access to Slate. Reconnect Slate to sign in again." };
  }

  const role = RoleSchema.safeParse(row.role);
  if (!role.success) {
    return { status: 403, message: `This account's role (${row.role}) has no access to Slate.` };
  }
  return { userId, orgId, role: role.data };
}
