import type { TenantContext } from "../tenant/context";
import { toolError, type ToolError } from "./errors";

// One admin check for every admin-only tool. The role was read from the
// membership table for THIS request (src/tenant/context.ts), so a demoted
// admin is refused at once, and the check lives in the handler because a
// client can call any tool by name whether or not tools/list showed it.
//
// The answer is a 403-style tool error, not a thrown exception: the model can
// read it and tell the person plainly, and nothing was changed.
export function requireAdmin(tenant: TenantContext, action: string): ToolError | null {
  if (tenant.role === "admin") return null;
  return toolError(
    `403 Forbidden: only company admins can ${action}. You are a member of this company, so ask one of its admins to do it.`,
  );
}
