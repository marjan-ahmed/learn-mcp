import { describe, expect, it } from "vitest";
import { createTestUser, type TestUser } from "./auth";
import { callTool, rpc, useToken } from "./mcp";

// Each user sees and changes only their own notes, and only admins can list
// the people in their company. The default user from test/setup.ts is
// replaced here by users made for each test.

async function noteBy(user: TestUser, text: string): Promise<string> {
  useToken(user.token);
  const result = await callTool("create_note", { account: "Private Traders", kind: "meeting", text });
  expect(result.isError).toBeFalsy();
  return result.structuredContent.note.id as string;
}

// Everything another user can try against a note they don't own.
async function expectNoAccess(other: TestUser, id: string, text: string): Promise<void> {
  useToken(other.token);

  const read = await callTool("get_note", { id });
  expect(read.isError).toBe(true);

  const list = await callTool("list_notes", { limit: 50 });
  expect((list.structuredContent.notes as { id: string }[]).map((n) => n.id)).not.toContain(id);

  const uri = `note://${id}`;
  const resource = await rpc("resources/read", { uri }, uri);
  expect(resource.result).toBeUndefined();
  expect(JSON.stringify(resource)).not.toContain(text);

  const resources = await rpc("resources/list", {});
  expect(resources.result.resources.map((r: { uri: string }) => r.uri)).not.toContain(uri);

  // A delete attempt must not remove it either.
  const del = await callTool("delete_note", { id });
  expect(del.isError).toBe(true);
}

describe("notes are private to each user", () => {
  it("hides a note from another user in the same company", async () => {
    const owner = await createTestUser("admin");
    const colleague = await createTestUser("member", owner.orgId);
    const id = await noteBy(owner, "Owner-only pricing note.");

    await expectNoAccess(colleague, id, "Owner-only pricing note.");

    // The owner still has it, so the delete attempt above changed nothing.
    useToken(owner.token);
    const mine = await callTool("get_note", { id });
    expect(mine.isError).toBeFalsy();
    expect(mine.structuredContent.note.text).toBe("Owner-only pricing note.");
  });

  it("hides a note from a user in another company", async () => {
    const owner = await createTestUser("admin");
    const outsider = await createTestUser("admin");
    const id = await noteBy(owner, "Company A secret.");

    await expectNoAccess(outsider, id, "Company A secret.");
  });
});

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
