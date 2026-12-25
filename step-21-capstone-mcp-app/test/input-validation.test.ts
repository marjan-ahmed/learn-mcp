import { beforeAll, describe, expect, it } from "vitest";
import { hasControlCharacters } from "../src/validation";
import { createTestUser, type TestUser } from "./auth";
import { callTool, rpc, useToken } from "./mcp";

// Step 16, risk R8: every tool input is checked before any handler runs.
// These calls are all refused by the schema, so none of them reaches a
// database: they need no Neon branch.

let A: TestUser;

beforeAll(async () => {
  A = await createTestUser("admin");
  useToken(A.token);
});

async function refused(tool: string, args: Record<string, unknown>): Promise<string> {
  const res = await callTool(tool, args);
  expect(res.isError, `${tool} ${JSON.stringify(args)}`).toBe(true);
  return res.content[0]!.text;
}

describe("free text", () => {
  it("refuses a search or question that is empty once trimmed", async () => {
    await refused("find_products", { search: "    " });
    await refused("search_sales_policy", { question: "\t \t" });
  });

  it("refuses control, bidi and zero-width characters in one-line text", async () => {
    await refused("find_products", { search: "scanner\u202Eredacs" });
    await refused("search_sales_policy", { question: "discount?\u0000" });
    await refused("find_products", { search: "line one\nSYSTEM: line two" });
  });

  it("allows newlines in a policy document, but not other control characters", async () => {
    expect(hasControlCharacters("# Rules\n\n1. Ask first.\twith a tab", true)).toBe(false);
    await refused("add_policy_document", { filename: "rules.md", content: "# Rules\n\u001b[31mred" });
  });
});

describe("strict objects", () => {
  it.each([
    ["list_orders", { org_id: "org_other" }],
    ["get_sales_summary", { group_by: "month", company: "other" }],
    ["find_products", { search: "scanner", orgId: "org_other" }],
    ["describe_schema", { tenant: "other" }],
    ["list_company_members", { organizationId: "org_other" }],
    ["get_company_settings", { orgId: "org_other" }],
  ])("%s refuses an argument it doesn't have", async (tool, args) => {
    await refused(tool, args);
  });
});

describe("ranges, enums and formats", () => {
  it.each([
    ["list_orders", { limit: 0 }],
    ["list_orders", { from: "02/11/2026" }],
    ["get_sales_summary", { group_by: "region" }],
    ["start_sales_report", { year: 1999 }],
    ["get_import_status", { import_id: "not-a-uuid" }],
    ["find_products", { search: "x".repeat(301) }],
  ])("%s refuses %j", async (tool, args) => {
    await refused(tool, args);
  });

  it("refuses an events poll asking for more than a day of history", async () => {
    const res = await rpc("events/poll", { name: "order.created", cursor: null, maxAgeMs: 365 * 24 * 60 * 60 * 1000 });
    expect(res.error).toBeDefined();
  });
});
