import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestUser, type TestUser } from "./auth";
import { callConfirmed, callTool, type ToolResult, useToken } from "./mcp";
import { A_ID, type Companies, createCompanies, deleteCompaniesOf } from "./tenancy/fixtures";

// Step 17, prompt 3: two test users in ONE company, over MCP.
//
// The tenancy suite proves company A can't see company B. This file proves the
// finer line inside one company: what belongs to a USER (their draft order,
// the imports they started) stays theirs, and a member can't use an admin's
// tools. Every call is a real JSON-RPC request to /mcp with that user's token,
// so it goes through the same auth, tenant module and Durable Object naming as
// a call from Claude or ChatGPT.

let companies: Companies | undefined;
let a: Companies["a"];
// A second admin in company A: bulk_import_orders is admin-only, so "another
// user's import" needs two admins of the same company.
let otherAdmin: TestUser;

beforeAll(async () => {
  companies = await createCompanies();
  a = companies.a;
  otherAdmin = await createTestUser("admin", a.orgId);
});

afterAll(async () => {
  await deleteCompaniesOf(companies);
});

// Calls a tool as one user.
async function as(user: TestUser, tool: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  useToken(user.token);
  return callTool(tool, args);
}

describe("draft orders belong to the user who made them", () => {
  it("one user's draft is invisible to another user of the same company, and to another company", async () => {
    const added = await as(a.admin, "add_to_draft", { customer_id: A_ID, items: [{ product_id: A_ID, quantity: 2 }] });
    expect(added.isError, JSON.stringify(added)).toBeFalsy();

    // The member of the same company has no draft.
    const memberView = await as(a.member, "view_draft");
    expect(memberView.structuredContent.status).toBe("empty");

    // Neither has company B's admin, even though B's IDs could collide.
    const otherCompany = await as(companies!.b.admin, "view_draft");
    expect(otherCompany.structuredContent.status).toBe("empty");
  });

  it("the second user's changes never touch the first user's draft", async () => {
    const added = await as(a.member, "add_to_draft", { customer_id: A_ID, items: [{ product_id: A_ID, quantity: 5 }] });
    expect(added.isError, JSON.stringify(added)).toBeFalsy();

    const adminView = await as(a.admin, "view_draft");
    expect(adminView.structuredContent.lines).toHaveLength(1);
    expect(adminView.structuredContent.lines[0].quantity).toBe(2);

    const memberView = await as(a.member, "view_draft");
    expect(memberView.structuredContent.lines[0].quantity).toBe(5);
  });
});

describe("imports belong to the admin who started them", () => {
  let importId: string;

  beforeAll(async () => {
    // bulk_import_orders asks for a confirmation first (step 16); callConfirmed
    // gives it the way the person would, with the token and the typed word.
    useToken(a.admin.token);
    const started = await callConfirmed("bulk_import_orders", {
      csv: `order_ref,order_date,customer_id,product_id,quantity\nT17-1,2026-11-03,${A_ID},${A_ID},1\n`,
    });
    expect(started.isError, JSON.stringify(started)).toBeFalsy();
    importId = started.structuredContent.import_id;
  });

  it("the admin who started it can follow it", async () => {
    const status = await as(a.admin, "get_import_status", { import_id: importId });
    expect(status.isError, JSON.stringify(status)).toBeFalsy();
    expect(status.structuredContent.import_id).toBe(importId);
  });

  it("another admin of the same company gets the same answer as for an import that doesn't exist", async () => {
    const theirs = await as(otherAdmin, "get_import_status", { import_id: importId });
    const nobodys = await as(otherAdmin, "get_import_status", { import_id: crypto.randomUUID() });
    expect(theirs.isError).toBe(true);
    // Identical "not found" answers, so the reply doesn't confirm the import exists.
    expect(theirs.content[0].text).toBe(nobodys.content[0].text);
  });

  it("another company's admin can't see it either", async () => {
    const status = await as(companies!.b.admin, "get_import_status", { import_id: importId });
    expect(status.isError).toBe(true);
    expect(JSON.stringify(status)).not.toContain(a.orgId);
  });
});

describe("a member can't use an admin's tools", () => {
  // Valid arguments for each admin-only tool, so the call gets past input
  // validation and reaches the role check in the handler.
  const adminCalls: [string, Record<string, unknown>][] = [
    ["list_company_members", {}],
    ["invite_member", { email: "new.person@example.com" }],
    ["remove_member", { email: "someone@example.com" }],
    ["update_company_settings", { currency: "EUR" }],
    ["update_company_playbook", { sales_targets: ["Sell more"] }],
    ["add_policy_document", { filename: "t17.md", content: "# Test\n1. A rule." }],
    ["approve_report", { run_id: crypto.randomUUID() }],
    ["upgrade_plan", { plan: "pro" }],
    ["bulk_import_orders", { csv: `order_ref,order_date,customer_id,product_id,quantity\nT17-2,2026-11-03,${A_ID},${A_ID},1\n` }],
  ];

  it.each(adminCalls)("%s is refused with a 403 for a member", async (tool, args) => {
    const result = await as(a.member, tool, args);
    expect(result.isError, `${tool}: ${JSON.stringify(result)}`).toBe(true);
    expect(result.content[0].text).toMatch(/403 Forbidden: only company admins/);
  });

  it("and the refused settings change really changed nothing", async () => {
    const settings = await as(a.member, "get_company_settings");
    expect(settings.structuredContent.currency).not.toBe("EUR");
  });
});
