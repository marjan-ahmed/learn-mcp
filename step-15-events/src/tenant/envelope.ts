import { z } from "zod";
import type { TenantContext } from "./context";

// The company travels with work that outlives the request that started it
// (book lesson 18.12; steps 12 to 15).
//
// A queue message, a Workflow run, a task or an event is handled later, in a
// different request, with no access token in hand. If the company isn't in the
// payload, the handler cannot know whose data it is touching. So every one of
// them carries this envelope, built from the verified tenant context, never
// from tool input.
//
// The envelope says who the work was for. It is not an authority: when the
// handler runs, it re-checks that the user is still a member of the company
// with a role that may do the work (AGENTS.md, "Authority at run time").
export const TenantEnvelopeSchema = z.object({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  // Ties the background work back to the call that started it, for logs and
  // for idempotency (a retried message must not create a second order).
  requestId: z.string().min(1).max(200),
});
export type TenantEnvelope = z.infer<typeof TenantEnvelopeSchema>;

export function tenantEnvelope(ctx: TenantContext): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}
