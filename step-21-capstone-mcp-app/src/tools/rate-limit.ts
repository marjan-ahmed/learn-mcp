import { forTenant } from "../db/tenant";
import { getTenant } from "../tenant";
import { safeDbErrorFields, toolError, type ToolError } from "./errors";

// Limits per person per org, counted in Neon (usage_counters). Generous: they
// stop a runaway loop, not a student.
//   read     every read-only tool
//   write    every other tool
//   confirm  calls that bring a confirmation back, so the typed word can't be
//            guessed by trying many times
export const RATE_LIMITS = {
  read: { limit: 120, seconds: 60, what: "reads per minute" },
  write: { limit: 20, seconds: 60, what: "changes per minute" },
  confirm: { limit: 10, seconds: 300, what: "confirmation attempts per 5 minutes" },
} as const;
export type RateKind = keyof typeof RATE_LIMITS;

// Counts this call in the current window and returns the new count. One
// statement, so parallel calls can't slip past each other. It also clears this
// person's windows from before today.
const COUNT_SQL = `
  WITH old AS (
    DELETE FROM usage_counters
     WHERE org_id = $1 AND user_id = $2 AND window_start < now() - interval '1 day'
  )
  INSERT INTO usage_counters (org_id, user_id, kind, window_start)
  VALUES ($1, $2, $3, to_timestamp(floor(extract(epoch FROM now()) / $4::int) * $4::int))
  ON CONFLICT (org_id, user_id, kind, window_start) DO UPDATE SET calls = usage_counters.calls + 1
  RETURNING calls, ceil(extract(epoch FROM window_start) + $4::int - extract(epoch FROM now()))::int AS wait`;

// Returns the error to send back, or null to carry on.
export async function rateLimit(kind: RateKind, tool: string): Promise<ToolError | null> {
  const { limit, seconds, what } = RATE_LIMITS[kind];
  const tenant = getTenant();
  try {
    const { rows } = await forTenant(tenant, (c) =>
      c.query<{ calls: number; wait: number }>(COUNT_SQL, [tenant.orgId, tenant.userId, kind, seconds]),
    );
    const { calls, wait } = rows[0]!;
    if (calls <= limit) return null;
    return toolError(`Nothing was done: you have reached the limit of ${limit} ${what}. Wait ${Math.max(1, wait)} seconds, then call ${tool} again. Don't retry sooner.`);
  } catch (err) {
    // Can't count, so don't run.
    console.error(JSON.stringify({ event: "rate_limit_error", kind, tool, ...safeDbErrorFields(err) }));
    return toolError(`Nothing was done: ${tool} couldn't start just now. Try it again in a moment.`);
  }
}
