import { describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth/claims";
import { resolveTenant } from "../src/tenant";
import { createTestUser, removeMember, setRole } from "./auth";

// The one place a request's tenant context is worked out.

describe("resolveTenant", () => {
  it("reads the org and user from the token and the role from D1", async () => {
    const user = await createTestUser();
    const tenant = await resolveTenant({ sub: user.userId, [ORG_CLAIM]: user.orgId }, "ray-123");

    if ("status" in tenant) throw new Error(`resolveTenant refused an active member: ${tenant.message}`);
    expect(tenant).toEqual({
      orgId: user.orgId,
      userId: user.userId,
      role: "student",
      requestId: "ray-123",
    });
  });

  it("gives a request with no cf-ray its own ID", async () => {
    const user = await createTestUser();
    const tenant = await resolveTenant({ sub: user.userId, [ORG_CLAIM]: user.orgId }, "");
    if ("status" in tenant) throw new Error("refused an active member");
    expect(tenant.requestId).not.toBe("");
    expect(tenant.requestId).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it("refuses a token with no org claim", async () => {
    const user = await createTestUser();
    const tenant = await resolveTenant({ sub: user.userId }, "req");
    expect(tenant).toMatchObject({ status: 403 });
  });

  it("refuses a token that names an org the user doesn't belong to", async () => {
    const user = await createTestUser();
    const other = await createTestUser();
    const tenant = await resolveTenant({ sub: user.userId, [ORG_CLAIM]: other.orgId }, "req");
    expect(tenant).toMatchObject({ status: 403 });
  });

  it("refuses a removed member on the next call, even with a token that hasn't expired", async () => {
    const user = await createTestUser();
    await removeMember(user.userId, user.orgId);
    const tenant = await resolveTenant({ sub: user.userId, [ORG_CLAIM]: user.orgId }, "req");
    expect(tenant).toMatchObject({ status: 403 });
    if ("status" in tenant) expect(tenant.message).toContain("no longer has access");
  });

  it("refuses a role the server doesn't know", async () => {
    const user = await createTestUser();
    await setRole(user.userId, user.orgId, "admin");
    const tenant = await resolveTenant({ sub: user.userId, [ORG_CLAIM]: user.orgId }, "req");
    expect(tenant).toMatchObject({ status: 403 });
  });
});
