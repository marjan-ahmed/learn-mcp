import { getMcpAuthContext } from "agents/mcp/server";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { RoleSchema, resolveCaller } from "../auth/caller";
import { resolveTenantConfig } from "./config";
import { TierSchema } from "./tier";

// The tenant context: who is calling, for which company, with what role and
// tier, on which request (book lessons 18.9, 18.10 and 19.7).
//
// It is resolved ONCE per /mcp request (src/index.ts) and handed to every tool,
// resource and prompt handler through the auth context, so nothing below this
// module reads the token, the membership table or the tier again.
//
// Every field comes from the server's own records:
//   orgId           the company in the verified token's `urn:learn-mcp:org_id` claim
//   userId          the token's `sub`
//   role            the `member` row in D1, read on this request (so removal and
//                   demotion take effect on the next call)
//   tier            the `tenants` table, defaulting to shared
//   databaseBinding the Hyperdrive binding that reaches that company's database
//                   (HYPERDRIVE for shared, the company's own for enterprise)
//   requestId       the cf-ray header, or a new UUID locally
// None of them can be set by a tool argument, a header the model writes, or
// the URL.
export const TenantSchema = z.object({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  role: RoleSchema,
  tier: TierSchema,
  // A binding name, never a connection string: the Worker holds none. The
  // database layer allows only Hyperdrive binding names (src/db/client.ts).
  databaseBinding: z.string().min(1).max(64),
  // cf-ray values are short; the limit stops a client-controlled header from
  // filling the logs with a huge string.
  requestId: z.string().min(1).max(200),
});
export type TenantContext = z.infer<typeof TenantSchema>;

// Why a request was refused after its token checked out.
export type TenantRefusal = { status: 403; message: string };

// Turns a verified access token into the request's tenant context. The
// membership and role check is resolveCaller's (src/auth/caller.ts), so this
// module adds only the parts the rest of step 7 needs: tier, database binding
// and request ID.
export async function resolveTenant(claims: JWTPayload, requestId: string): Promise<TenantContext | TenantRefusal> {
  const caller = await resolveCaller(claims);
  if ("status" in caller) return caller;

  // Step 7's tenants table decides where the company's data lives. The lookup
  // happens once per request here, never per tool, and only for a caller whose
  // membership already checked out.
  const config = await resolveTenantConfig(caller.orgId);
  return {
    ...caller,
    ...config,
    // A request with no cf-ray (a test, or a local run) still gets an ID, so
    // every request can be logged and traced the same way.
    requestId: requestId.trim() === "" ? crypto.randomUUID() : requestId,
  };
}

// For tool, resource and prompt handlers: the tenant context of the current
// request. /mcp only runs handlers after resolveTenant() succeeded, so a
// missing context is a bug in the server, not something a user did, and it
// fails loudly.
export function getTenant(): TenantContext {
  const parsed = TenantSchema.safeParse(getMcpAuthContext()?.props);
  if (!parsed.success) {
    throw new Error("No tenant context on this request. Is /mcp behind requireMcpAuth?");
  }
  return parsed.data;
}
