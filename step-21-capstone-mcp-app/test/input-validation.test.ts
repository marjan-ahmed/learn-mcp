import { beforeAll, describe, expect, it } from "vitest";
import { hasControlCharacters } from "../src/validation";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";

// Every tool input is checked before any handler runs, so none of these calls
// reaches a database.

let A: TestUser;

beforeAll(async () => {
  A = await createTestUser();
  useToken(A.token);
});

async function refused(tool: string, args: Record<string, unknown>): Promise<string> {
  const res = await callTool(tool, args);
  expect(res.isError, `${tool} ${JSON.stringify(args)}`).toBe(true);
  return res.content[0]!.text;
}

describe("what the input schemas refuse", () => {
  it.each([
    ["my_progress", { org_id: "org_other" }],
    ["my_progress", { user_id: "user_other" }],
    ["delete_my_data", { user_id: "user_other" }],
    ["my_progress", { subject: "Chemistry; DROP TABLE attempts" }],
    ["my_progress", { grade: 8 }],
    ["my_progress", { topic: "x".repeat(21) }],
    ["delete_my_data", { confirmation_token: "x".repeat(5000) }],
  ])("%s refuses %j", async (tool, args) => {
    await refused(tool, args);
  });

  it("spots control, bidi and zero-width characters", () => {
    expect(hasControlCharacters("scanner\u202Eredacs")).toBe(true);
    expect(hasControlCharacters("line one\nline two")).toBe(true);
    expect(hasControlCharacters("line one\n\tline two", true)).toBe(false);
  });
});
