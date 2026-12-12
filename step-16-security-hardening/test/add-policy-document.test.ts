import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestUser, type TestUser } from "./auth";
import { forTenant } from "../src/db/tenant";
import { callConfirmed, callTool, useToken } from "./mcp";
import { deleteCompanies, requireDatabase, withOwner } from "./neon";

const SCANNER = "Handheld barcode scanner for counting stock in a warehouse.";

let admin!: TestUser;
let member!: TestUser;

beforeAll(async () => {
  requireDatabase();
  admin = await createTestUser("admin");
  member = await createTestUser("member");
}, 120_000);

afterAll(async () => {
  const orgIds = [admin.orgId, member.orgId];
  await deleteCompanies(orgIds);
  await withOwner((owner) => owner.query("DELETE FROM policy_documents WHERE org_id = ANY($1::text[])", [orgIds]));
}, 120_000);

function policyMarkdown(title: string, rules: string[]): string {
  const lines = [`# ${title}`, ""];
  for (const [i, rule] of rules.entries()) {
    lines.push(`${i + 1}. ${rule}`);
  }
  return lines.join("\n");
}

describe("add_policy_document", { timeout: 120_000 }, () => {
  it("admin can add a policy document and it becomes searchable", async () => {
    useToken(admin.token);

    const content = policyMarkdown("Returns", [
      "A customer may return any item within 30 days for a full refund.",
      "Opened software cannot be returned after 14 days.",
      "Returns require the original receipt.",
    ]);

    const reply = await callConfirmed("add_policy_document", {
      filename: "returns.md",
      content,
    });

    expect(reply.isError).toBeFalsy();
    const result = reply.structuredContent;
    expect(result.document_id).toBe("returns");
    expect(result.title).toBe("Returns");
    expect(result.passages).toBe(3);
    expect(result.model).toBeDefined();

    // Now search for it
    const search = await callTool("search_sales_policy", { question: "Can I return an opened software item?" });
    expect(search.isError).toBeFalsy();
    expect(search.structuredContent.abstained).toBe(false);
    expect(search.structuredContent.passages.length).toBeGreaterThan(0);
    const found = (search.structuredContent.passages as { content: string }[]).some((p) =>
      p.content.includes("Opened software"),
    );
    expect(found).toBe(true);
  });

  it("member (non-admin) gets a 403 error", async () => {
    useToken(member.token);

    const content = policyMarkdown("Test", ["1. A test rule."]);
    const reply = await callConfirmed("add_policy_document", {
      filename: "test.md",
      content,
    });

    expect(reply.isError).toBe(true);
    expect(reply.content[0].text).toContain("403 Forbidden");
    expect(reply.content[0].text).toContain("only company admins");
  });

  it("rejects document that is too large", async () => {
    useToken(admin.token);

    const hugeRule = "x".repeat(60_000);
    const content = policyMarkdown("Huge", [hugeRule]);

    const reply = await callConfirmed("add_policy_document", {
      filename: "huge.md",
      content,
    });

    expect(reply.isError).toBe(true);
    expect(reply.content[0].text).toContain("Too big");
  });

  it("rejects document with no rules", async () => {
    useToken(admin.token);

    const content = "# No Rules Here\n\nJust some text without numbered lines.";

    const reply = await callConfirmed("add_policy_document", {
      filename: "norules.md",
      content,
    });

    expect(reply.isError).toBe(true);
    expect(reply.content[0].text).toContain("no numbered rules");
  });

  it("rejects document with too many rules", async () => {
    useToken(admin.token);

    const manyRules = Array.from({ length: 250 }, (_, i) => `Rule number ${i + 1}.`);
    const content = policyMarkdown("Too Many", manyRules);

    const reply = await callConfirmed("add_policy_document", {
      filename: "toomany.md",
      content,
    });

    expect(reply.isError).toBe(true);
    expect(reply.content[0].text).toContain("exceeds the limit");
  });

  it("replaces an existing document with the same filename", async () => {
    useToken(admin.token);

    // Add first version
    const v1 = policyMarkdown("Discounts V1", [
      "A manager may discount up to 40 percent on one order.",
      "A manager may approve a discount on a large order.",
      "Large orders get a discount when a manager approves it.",
    ]);
    await callConfirmed("add_policy_document", { filename: "discounts.md", content: v1 });

    // Search finds V1
    let search = await callTool("search_sales_policy", { question: "What discount can a manager approve on a large order?" });
    expect(search.structuredContent.passages.some((p: { content: string }) => p.content.includes("40 percent"))).toBe(true);

    // Replace with V2
    const v2 = policyMarkdown("Discounts V2", [
      "A manager may discount up to 50 percent on one order.",
      "A manager may approve a discount on a large order.",
      "Large orders get a discount when a manager approves it.",
    ]);
    const reply = await callConfirmed("add_policy_document", { filename: "discounts.md", content: v2 });
    expect(reply.isError).toBeFalsy();
    expect(reply.structuredContent.passages).toBe(3);

    // Search finds V2, not V1
    search = await callTool("search_sales_policy", { question: "What discount can a manager approve on a large order?" });
    const contents = (search.structuredContent.passages as { content: string }[]).map((p) => p.content);
    expect(contents.some((c) => c.includes("50 percent"))).toBe(true);
    expect(contents.some((c) => c.includes("40 percent"))).toBe(false);
  });

  it("validates filename format", async () => {
    useToken(admin.token);

    const content = policyMarkdown("Test", ["1. A test rule."]);

    // Bad filename: uppercase
    let reply = await callConfirmed("add_policy_document", { filename: "Returns.md", content });
    expect(reply.isError).toBe(true);

    // Bad filename: no .md
    reply = await callConfirmed("add_policy_document", { filename: "returns", content });
    expect(reply.isError).toBe(true);

    // Bad filename: spaces
    reply = await callConfirmed("add_policy_document", { filename: "returns policy.md", content });
    expect(reply.isError).toBe(true);

    // Good filename
    reply = await callConfirmed("add_policy_document", { filename: "returns.md", content });
    expect(reply.isError).toBeFalsy();
  });
});