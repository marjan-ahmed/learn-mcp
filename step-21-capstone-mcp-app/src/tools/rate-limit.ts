import { RATE_LIMITS, userState, type RateKind } from "../state/user-state";
import { getTenant } from "../tenant";
import { safeDbErrorFields, toolError, type ToolError } from "./errors";

// Step 16 (SECURITY.md R8): per-user limits beyond writes. Same shape as
// writeLimit: a recoverable isError result that says nothing happened and
// when to try again. The count lives in the caller's own UserState object,
// named from the verified token (org:<orgId>:user:<userId>), never from tool
// input, so one user's calls never use up another's, in any company.

const WHAT: Record<RateKind, string> = {
  read: "reads",
  search: "searches",
  import: "import calls",
  report: "report starts",
  subscribe: "webhook subscriptions",
  confirm: "confirmation attempts",
};

function window(ms: number): string {
  return ms >= 3_600_000 ? `${ms / 3_600_000} hour${ms === 3_600_000 ? "" : "s"}` : ms >= 120_000 ? `${ms / 60_000} minutes` : "minute";
}

export function rateLimitMessage(kind: RateKind, name: string, retryAfterSeconds: number): string {
  const { limit, windowMs } = RATE_LIMITS[kind];
  const s = retryAfterSeconds;
  return (
    `Nothing was done: you have reached the limit of ${limit} ${WHAT[kind]} per ${window(windowMs)}. ` +
    `Wait ${s} second${s === 1 ? "" : "s"}, then call ${name} again. Don't retry sooner.`
  );
}

// Returns the error to send back, or null to carry on.
export async function rateLimit(kind: RateKind, name: string): Promise<ToolError | null> {
  let slot;
  try {
    slot = await userState(getTenant()).takeSlot(kind);
  } catch (err) {
    console.error(JSON.stringify({ event: "rate_limit_error", kind, tool: name, ...safeDbErrorFields(err) }));
    return toolError(`Nothing was done: ${name} couldn't start just now. Try it again in a moment.`);
  }
  return slot.ok ? null : toolError(rateLimitMessage(kind, name, slot.retryAfterSeconds));
}
