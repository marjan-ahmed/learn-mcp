import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { ORG_CLAIM } from "../src/auth/claims";
import { createTestUser, signAccessToken, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteRowsOf, givePass, requireDatabase, withOwner } from "./neon";

// A student who skips the short test after a topic isn't asked again for a week.

// Many calls to a real database, one after another.
vi.setConfig({ testTimeout: 300_000 });

let ann: TestUser;
let ben: TestUser;
const as = async (who: TestUser) => useToken(await signAccessToken({ sub: who.userId, [ORG_CLAIM]: who.orgId, scope: "mcp:read mcp:write" }));
const skipped = async () => JSON.stringify((await callTool("get_my_profile", {})).structuredContent).includes('"skip_topic_test":true');
const move = (days: number) => withOwner((c) => c.query("UPDATE study_profiles SET tests_skipped_at = now() - make_interval(days => $2) WHERE user_id = $1", [ann.userId, days]));

beforeAll(async () => {
  requireDatabase();
  [ann, ben] = await Promise.all([createTestUser(), createTestUser()]);
  await Promise.all([givePass(ann), givePass(ben)]);
});
afterAll(() => deleteRowsOf([ann, ben]));

it("remembers a skip for a week, for that student only", async () => {
  await as(ben);
  await callTool("set_my_profile", { grade: 10, subjects: ["chemistry"] });
  await as(ann);
  await callTool("set_my_profile", { grade: 10, subjects: ["chemistry"] });
  expect(await skipped()).toBe(false);
  expect((await callTool("set_my_profile", { skip_topic_test: true })).isError).toBeFalsy();
  expect(await skipped()).toBe(true);
  expect((await callTool("get_my_profile", {})).content[0]!.text).toContain("don't offer one");

  // Saving something else on the sixth day keeps the skip and doesn't start it again.
  await move(6);
  await callTool("set_my_profile", { exam_date: "2027-04-20" });
  expect(await skipped()).toBe(true);
  await move(8);
  expect(await skipped()).toBe(false);

  await callTool("set_my_profile", { skip_topic_test: true });
  await callTool("set_my_profile", { skip_topic_test: false });
  expect(await skipped()).toBe(false);

  await callTool("set_my_profile", { skip_topic_test: true });
  await as(ben);
  expect(await skipped()).toBe(false);
});
