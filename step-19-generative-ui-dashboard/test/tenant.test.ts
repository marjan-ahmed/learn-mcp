import { describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth/claims";
import {
  resolveTenant,
  tenantEnvelope,
  tenantKey,
  tenantObjectName,
  TenantEnvelopeSchema,
  type TenantContext,
} from "../src/tenant";
import { createTestUser, removeMember, setRole } from "./auth";

// The helpers that carry the company into every store and background job, and
// the one place a request's tenant context is worked out. The end-to-end checks
// (a token that names another company, an admin tool after a demotion) are in
// tenancy.test.ts and auth.test.ts.

const companyA: TenantContext = {
  orgId: "org_a",
  userId: "user_1",
  role: "admin",
  tier: "shared",
  databaseBinding: "HYPERDRIVE",
  requestId: "req_1",
};

describe("tenantKey", () => {
  it("always starts the key with org:<company>:", () => {
    expect(tenantKey(companyA, "settings")).toBe("org:org_a:settings");
  });

  it("keeps the parts in order, so nested keys stay readable", () => {
    expect(tenantKey(companyA, "orders", "page", "2")).toBe("org:org_a:orders:page:2");
  });

  it("gives two companies different keys for the same parts", () => {
    const companyB: TenantContext = { ...companyA, orgId: "org_b" };
    expect(tenantKey(companyA, "settings")).not.toBe(tenantKey(companyB, "settings"));
  });

  it("refuses a missing company, an empty part and a part that contains ':'", () => {
    expect(() => tenantKey({ ...companyA, orgId: "  " }, "settings")).toThrow(/company/);
    expect(() => tenantKey(companyA, "")).toThrow(/non-empty/);
    // "a:b" as one part and "a", "b" as two would look the same otherwise.
    expect(() => tenantKey(companyA, "a:b")).toThrow(/contains ":"/);
  });
});

describe("tenantObjectName", () => {
  it("names the object after the company and the user", () => {
    expect(tenantObjectName(companyA)).toBe("org:org_a:user:user_1");
  });

  it("never puts two companies' users with the same ID on one object", () => {
    const companyB: TenantContext = { ...companyA, orgId: "org_b" };
    // The same userId in two companies is the leak this helper prevents.
    expect(tenantObjectName(companyA)).not.toBe(tenantObjectName(companyB));
  });

  it("refuses a context with no user", () => {
    expect(() => tenantObjectName({ ...companyA, userId: "" })).toThrow(/user/);
  });
});

describe("the tenant envelope", () => {
  it("carries the company, user and request ID, and nothing else", () => {
    expect(tenantEnvelope(companyA)).toEqual({ orgId: "org_a", userId: "user_1", requestId: "req_1" });
  });

  it("validates a message read back in a later step", () => {
    expect(TenantEnvelopeSchema.safeParse(tenantEnvelope(companyA)).success).toBe(true);
    expect(TenantEnvelopeSchema.safeParse({ orgId: "", userId: "user_1", requestId: "req_1" }).success).toBe(false);
    expect(TenantEnvelopeSchema.safeParse({ orgId: "org_a" }).success).toBe(false);
  });
});

describe("resolveTenant", () => {
  it("reads the company and user from the token, the role from D1, and defaults to shared tier", async () => {
    const user = await createTestUser("member");
    const tenant = await resolveTenant({ sub: user.userId, [ORG_CLAIM]: user.orgId }, "ray-123");

    if ("status" in tenant) throw new Error(`resolveTenant refused an active member: ${tenant.message}`);
    expect(tenant).toEqual({
      orgId: user.orgId,
      userId: user.userId,
      role: "member",
      // This test company has no tenants row, and that is the default: the
      // shared tables with row-level security (TENANCY.md, decision 5).
      tier: "shared",
      databaseBinding: "HYPERDRIVE",
      requestId: "ray-123",
    });
  });

  it("gives a request with no cf-ray its own ID", async () => {
    const user = await createTestUser("admin");
    const tenant = await resolveTenant({ sub: user.userId, [ORG_CLAIM]: user.orgId }, "");
    if ("status" in tenant) throw new Error("refused an active member");
    expect(tenant.requestId).not.toBe("");
    expect(tenant.requestId).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it("refuses a token with no company claim", async () => {
    const user = await createTestUser("admin");
    const tenant = await resolveTenant({ sub: user.userId }, "req");
    expect(tenant).toMatchObject({ status: 403 });
  });

  it("refuses a token that names a company the user doesn't belong to", async () => {
    const user = await createTestUser("admin");
    const other = await createTestUser("admin");
    const tenant = await resolveTenant({ sub: user.userId, [ORG_CLAIM]: other.orgId }, "req");
    expect(tenant).toMatchObject({ status: 403 });
  });

  it("refuses a removed member on the next call, even with a token that hasn't expired", async () => {
    const user = await createTestUser("member");
    await removeMember(user.userId, user.orgId);
    const tenant = await resolveTenant({ sub: user.userId, [ORG_CLAIM]: user.orgId }, "req");
    expect(tenant).toMatchObject({ status: 403 });
    if ("status" in tenant) expect(tenant.message).toContain("no longer a member");
  });

  it("reads a demoted admin's new role on the next call", async () => {
    const user = await createTestUser("admin");
    await setRole(user.userId, user.orgId, "member");
    const tenant = await resolveTenant({ sub: user.userId, [ORG_CLAIM]: user.orgId }, "req");
    if ("status" in tenant) throw new Error("refused a member who is still in the company");
    expect(tenant.role).toBe("member");
  });

  it("refuses a role the server doesn't know", async () => {
    const user = await createTestUser("member");
    await setRole(user.userId, user.orgId, "owner");
    const tenant = await resolveTenant({ sub: user.userId, [ORG_CLAIM]: user.orgId }, "req");
    expect(tenant).toMatchObject({ status: 403 });
  });
});
