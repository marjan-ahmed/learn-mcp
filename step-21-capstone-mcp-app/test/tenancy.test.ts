import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTestUser, setRole } from "./auth";
import { authHeader, callTool, readReply, useToken } from "./mcp";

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

  it("refuses a demoted admin on the next call", async () => {
    const admin = await createTestUser("admin");

    useToken(admin.token);
    expect((await callTool("list_company_members", {})).isError).toBeFalsy();

    // The token hasn't expired: the role is re-read from the membership table
    // on every request, so the demotion takes effect immediately.
    await setRole(admin.userId, admin.orgId, "member");
    const result = await callTool("list_company_members", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("403 Forbidden");
  });

  // Step 16: strict schemas refuse these arguments instead of dropping them.
  it("refuses an argument that names another company or user, and leaks nothing of it", async () => {
    const companyA = await createTestUser("admin");
    const companyB = await createTestUser("admin");

    useToken(companyA.token);
    // None of these is in the tool's schema; the company comes only from the
    // token. The call must still return company A's members and none of B's.
    const result = await callTool("list_company_members", {
      org_id: companyB.orgId,
      orgId: companyB.orgId,
      organizationId: companyB.orgId,
      company_id: companyB.orgId,
      tenant_id: companyB.orgId,
      user_id: companyB.userId,
      userId: companyB.userId,
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain(`${companyB.userId}@example.com`);

    const own = await callTool("list_company_members", {});
    expect(own.isError).toBeFalsy();
    const emails = (own.structuredContent.members as { email: string }[]).map((m) => m.email);
    expect(emails).toEqual([`${companyA.userId}@example.com`]);
    expect(emails).not.toContain(`${companyB.userId}@example.com`);
  });
});

describe("no tool takes a company or user as input", () => {
  it("offers no org, tenant, company or user field in any input schema", async () => {
    const res = await exports.default.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
          ...authHeader(),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1" },
            },
          },
        }),
      }),
    );
    const reply = (await readReply(res)) as unknown as {
      result: { tools: { name: string; inputSchema?: { properties?: Record<string, unknown> } }[] };
    };
    expect(reply.result.tools.length).toBeGreaterThan(0);

    // Compare normalised names, so org_id, orgId and ORG-ID are all caught.
    const forbidden = new Set(["orgid", "organizationid", "companyid", "tenantid", "userid"]);
    for (const tool of reply.result.tools) {
      for (const field of Object.keys(tool.inputSchema?.properties ?? {})) {
        expect(forbidden.has(field.replaceAll("_", "").toLowerCase()), `${tool.name}.${field}`).toBe(false);
      }
    }
  });
});
