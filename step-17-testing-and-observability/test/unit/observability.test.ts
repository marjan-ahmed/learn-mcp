import { describe, expect, it } from "vitest";
import { errorType, toolCallLogLine, withSpan } from "../../src/observability";

// Step 17: the tool-call log line and the span helper. Pure checks, no
// database: what a log line may hold, and that a span never changes a result
// or an error.

const base = {
  orgId: "org_1",
  actor: "user_1",
  actorType: "user" as const,
  tool: "create_order",
  outcome: "ok",
  code: null,
  argKeys: ["customer_id", "items"],
  requestId: "req_1",
  durationMs: 41.6,
};

describe("the tool-call log line", () => {
  it("has the fields to search by, with argument names but no values", () => {
    expect(toolCallLogLine(base)).toEqual({
      audit: true,
      event: "tool_call",
      tool: "create_order",
      org_id: "org_1",
      actor: "user_1",
      actor_type: "user",
      outcome: "ok",
      code: null,
      error_type: null,
      arg_keys: ["customer_id", "items"],
      request_id: "req_1",
      duration_ms: 42,
    });
  });

  it("only ever holds the fields it was built from", () => {
    // A caller passing extra data (an email, the arguments) must not see it logged.
    const leaky = { ...base, email: "amna@example.com", args: { customer_id: 3 } } as typeof base;
    const line = JSON.stringify(toolCallLogLine(leaky));
    expect(line).not.toContain("amna@example.com");
    expect(line).not.toContain('"args"');
  });
});

describe("errorType", () => {
  it("names the error's class and keeps a Postgres SQLSTATE", () => {
    expect(errorType(new TypeError("boom"))).toBe("TypeError");
    expect(errorType(Object.assign(new Error("duplicate key value: amna@example.com"), { code: "23505" }))).toBe("Error:23505");
  });

  it("never returns the message, or a name that could carry data", () => {
    const err = Object.assign(new Error("postgres://owner:secret@host/db"), { name: "postgres://owner:secret@host" });
    expect(errorType(err)).toBe("Error");
    expect(errorType("a plain string error")).toBe("Error");
  });
});

describe("withSpan", () => {
  it("returns what the work returns", async () => {
    await expect(withSpan("test.ok", { n: 1 }, async () => 7)).resolves.toBe(7);
  });

  it("passes an error on unchanged", async () => {
    const err = new RangeError("nope");
    await expect(withSpan("test.fail", {}, async () => Promise.reject(err))).rejects.toBe(err);
  });
});
