import { describe, expect, it } from "vitest";
import { createTestUser } from "./auth";
import { callTool, useToken } from "./mcp";

// Only admins can list the people in their company, and only their own
// company. The default user from test/setup.ts is replaced here by users made
// for each test. Sales data isolation between companies is in sales.test.ts.

describe("list_company_members (admins only)", () => {
  it("lists the admin's own company, and no one else's", async () => {
    const admin = await createTestUser("admin");
    const member = await createTestUser("member", admin.orgId);
    const stranger = await createTestUser("admin");

    useToken(admin.token);
    const result = await callTool("list_company_members", {});
    expect(result.isError).toBeFalsy();
    const emails = (result.structuredContent.members as { email: string; role: string }[]).map((m) => m.email);
    expect(emails).toEqual([`${admin.userId}@example.com`, `${member.userId}@example.com`]);
    expect(emails).not.toContain(`${stranger.userId}@example.com`);
  });

  it("refuses a member with a clear 403 error", async () => {
    const admin = await createTestUser("admin");
    const member = await createTestUser("member", admin.orgId);

    useToken(member.token);
    const result = await callTool("list_company_members", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("403 Forbidden");
    expect(result.structuredContent).toBeUndefined();
  });
});
