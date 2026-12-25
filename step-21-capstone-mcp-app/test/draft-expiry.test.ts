import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { DRAFT_TTL_MS, userState, type UserState } from "../src/state/user-state";
import type { TenantContext } from "../src/tenant";

// The 24-hour expiry, tested on the object itself (no Neon, no sign-in).
// Each test takes its own user, so its own object.
let n = 0;
function draftObject() {
  const tenant: TenantContext = {
    orgId: "org_expiry",
    userId: `user_${++n}`,
    role: "member",
    tier: "shared",
    databaseBinding: "HYPERDRIVE",
    requestId: "test",
  };
  return userState(tenant);
}

type Stub = ReturnType<typeof draftObject>;
const add = (stub: Stub) => stub.addToDraft(1, [{ productId: 1, quantity: 1 }]);
const alarmAt = (stub: Stub) => runInDurableObject(stub, (_: UserState, state) => state.storage.getAlarm());
// Pretend the last change was this long ago.
const age = (stub: Stub, ms: number) =>
  runInDurableObject(stub, (_: UserState, state) => {
    state.storage.sql.exec("UPDATE draft SET updated_at = updated_at - ?", ms);
  });

describe("draft expiry", () => {
  it("sets the alarm 24 hours after the last change", async () => {
    const stub = draftObject();
    const before = Date.now();
    await add(stub);
    const first = (await alarmAt(stub))!;
    expect(first).toBeGreaterThanOrEqual(before + DRAFT_TTL_MS);
    expect(first).toBeLessThanOrEqual(Date.now() + DRAFT_TTL_MS);

    await stub.getDraft(); // looking is not a change
    expect(await alarmAt(stub)).toBe(first);
    await add(stub);
    expect((await alarmAt(stub))!).toBeGreaterThanOrEqual(first);
  });

  it("deletes a draft left untouched for 24 hours, even after the object left memory", async () => {
    const stub = draftObject();
    await add(stub);
    await age(stub, DRAFT_TTL_MS);
    await evictDurableObject(stub);

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.getDraft()).toBeNull();
    expect(await alarmAt(stub)).toBeNull();
  });

  it("keeps a newer draft if the alarm runs early, and sets it again", async () => {
    const stub = draftObject();
    await add(stub);
    await age(stub, DRAFT_TTL_MS - 60_000);

    await runDurableObjectAlarm(stub);
    expect(await stub.getDraft()).not.toBeNull();
    expect((await alarmAt(stub))!).toBeLessThanOrEqual(Date.now() + 60_000);
  });

  it("drops the alarm when the draft is cleared", async () => {
    const stub = draftObject();
    await add(stub);
    await stub.clearDraft();
    expect(await alarmAt(stub)).toBeNull();
  });
});
