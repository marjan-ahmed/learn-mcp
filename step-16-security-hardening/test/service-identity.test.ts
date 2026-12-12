import { afterEach, describe, expect, it, vi } from "vitest";
import { OUTBOX_RELAY } from "../src/auth/service";
import { runOutboxRelay } from "../src/events/relay";

// Step 16: the cron relay has no person behind it, so it runs as its own
// service identity, with the least scope it needs, and every run says so in
// the audit log (AGENTS.md "Authority at run time").

afterEach(() => vi.restoreAllMocks());

describe("the outbox relay's service identity", () => {
  it("is a named service with only outbox and publish rights", () => {
    expect(OUTBOX_RELAY.id).toBe("service:outbox-relay");
    expect(OUTBOX_RELAY.may.every((right) => /^(outbox|events-queue):/.test(right))).toBe(true);
    // Nothing on orders, members, settings or any user's behalf.
    expect(OUTBOX_RELAY.may.join(" ")).not.toMatch(/order|member|setting|user/);
  });

  it("logs every run as service:outbox-relay, never as a person", async () => {
    const logged: Record<string, unknown>[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      if (typeof line === "string" && line.startsWith("{")) logged.push(JSON.parse(line));
    });
    await runOutboxRelay();
    const audit = logged.filter((l) => l.audit === true);
    expect(audit.map((l) => l.event)).toEqual(expect.arrayContaining(["outbox_relay_started", "outbox_relay_finished"]));
    for (const line of audit) {
      expect(line.actor).toBe("service:outbox-relay");
      expect(line.actor_type).toBe("service");
    }
  }, 120_000);
});
