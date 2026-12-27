import { getMcpAuthContext } from "agents/mcp/server";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { CallerSchema, resolveCaller, type CallerRefusal } from "../auth/caller";

// The tenant context: who is calling, in which org, with what role, on which
// request (book lessons 18.9, 18.10 and 19.7). It is resolved ONCE per /mcp
// request (src/index.ts), from the server's own records:
//
//   orgId      the org in the verified token
//   userId     the token's `sub`
//   role       the `member` row in D1, read on this request, so a removal or
//              demotion takes effect on the next call
//   requestId  the cf-ray header, or a new UUID locally
//
// None of them can be set by a tool argument.
export const TenantSchema = CallerSchema.extend({
  // Limited, so a client-controlled header can't fill the logs.
  requestId: z.string().min(1).max(200),
});
export type TenantContext = z.infer<typeof TenantSchema>;

export async function resolveTenant(claims: JWTPayload, requestId: string): Promise<TenantContext | CallerRefusal> {
  const caller = await resolveCaller(claims);
  if ("status" in caller) return caller;
  return { ...caller, requestId: requestId.trim().slice(0, 200) || crypto.randomUUID() };
}

// For tool handlers. /mcp only runs them after resolveTenant() succeeded, so a
// missing context is a bug in the server, and it fails loudly.
export function getTenant(): TenantContext {
  const parsed = TenantSchema.safeParse(getMcpAuthContext()?.props);
  if (!parsed.success) throw new Error("No tenant context on this request. Is /mcp behind requireMcpAuth?");
  return parsed.data;
}
