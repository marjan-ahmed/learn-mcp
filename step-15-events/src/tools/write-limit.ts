import { userState, WRITE_LIMIT } from "../state/user-state";
import { getTenant } from "../tenant";
import { safeDbErrorFields, toolError, type ToolError } from "./errors";

// The first line of every tool that writes (every tool without
// readOnlyHint: true; test/write-limit.test.ts fails if one is missed).
// Returns the error to send back, or null to carry on.
//
// It is an `isError` result rather than an HTTP 429, so the model reads it,
// knows nothing happened, and knows when to try again.
export async function writeLimit(tool: string): Promise<ToolError | null> {
  let slot;
  try {
    slot = await userState(getTenant()).takeWriteSlot();
  } catch (err) {
    // Can't count, so don't write.
    console.error(JSON.stringify({ event: "write_limit_error", tool, ...safeDbErrorFields(err) }));
    return toolError(`Nothing was changed: ${tool} couldn't start just now. Try it again in a moment.`);
  }
  if (slot.ok) return null;
  const s = slot.retryAfterSeconds;
  return toolError(
    `Nothing was changed: you have reached the limit of ${WRITE_LIMIT} changes a minute. Wait ${s} second${s === 1 ? "" : "s"}, then call ${tool} again with the same arguments. Don't retry sooner. Reading tools still work.`,
  );
}
