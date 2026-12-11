import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userState } from "../src/state/user-state";
import type { TenantContext } from "../src/tenant";

// Two companies can each have a user with the same ID. Durable Object names are
// shared by the whole Worker, so only the company in the name keeps them apart.
const inCompanyA: TenantContext = {
  orgId: "org_a",
  userId: "user_1",
  role: "member",
  tier: "shared",
  databaseBinding: "HYPERDRIVE",
  requestId: "req_a",
};
const inCompanyB: TenantContext = { ...inCompanyA, orgId: "org_b", requestId: "req_b" };

const write = (tenant: TenantContext, value: string) =>
  runInDurableObject(userState(tenant), (_object, state) => state.storage.put("note", value));
const read = (tenant: TenantContext) =>
  runInDurableObject(userState(tenant), (_object, state) => state.storage.get<string>("note"));

describe("userState", () => {
  it("gives the same user ID in two companies two different objects", async () => {
    expect(userState(inCompanyA).id.equals(userState(inCompanyB).id)).toBe(false);

    await write(inCompanyA, "company A's draft");
    expect(await read(inCompanyB)).toBeUndefined();

    await write(inCompanyB, "company B's draft");
    expect(await read(inCompanyA)).toBe("company A's draft");
  });

  it("reaches the same object again on a later request", async () => {
    await write(inCompanyA, "kept");
    expect(await read({ ...inCompanyA, requestId: "req_later" })).toBe("kept");
  });
});
