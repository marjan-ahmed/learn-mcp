import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth/claims";
import { createTestUser, signAccessToken, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteRowsOf, requireDatabase, withOwner } from "./neon";

// The today tool, on a made-up HSSC subject, as test/study-tools.test.ts does.

const SUBJECT = "made-up-today";
let fresh: TestUser;
let practised: TestUser;
let pending: TestUser;
let dated: TestUser;
let crq = 0;

const as = async (user: TestUser) => useToken(await signAccessToken({ sub: user.userId, [ORG_CLAIM]: user.orgId, scope: "mcp:read mcp:write" }));
const today = async (args: Record<string, unknown> = {}) => (await callTool("today", args)).structuredContent;
const day = (fromNow: number) => new Date(Date.now() + fromNow * 86_400_000).toISOString().slice(0, 10);

async function removeSubject(): Promise<void> {
  await withOwner(async (c) => {
    await c.query(`DELETE FROM attempts WHERE question_id IN (SELECT question_id FROM questions q JOIN slos o USING (slo_id)
      JOIN subtopics USING (subtopic_id) JOIN topics USING (topic_id) JOIN subjects su USING (subject_id) WHERE su.slug = $1)`, [SUBJECT]);
    await c.query("DELETE FROM subjects WHERE slug = $1", [SUBJECT]);
  });
}

// The made-up subject isn't in the catalogue, so the profile is saved straight
// into the table.
const study = (who: TestUser) =>
  withOwner((c) => c.query("INSERT INTO study_profiles (org_id, user_id, grade, subjects) VALUES ($1, $2, 11, $3)", [who.orgId, who.userId, [SUBJECT]]));

beforeAll(async () => {
  requireDatabase();
  await removeSubject();
  await withOwner(async (c) => {
    const id = async (sql: string, values: unknown[] = []) => (await c.query<{ id: number }>(sql, values)).rows[0]!.id;
    const subject = await id("INSERT INTO subjects (level_code, slug, name, config) VALUES ('hssc', $1, 'Made Up', '{}') RETURNING subject_id AS id", [SUBJECT]);
    const topic = await id("INSERT INTO topics (subject_id, grade, number, title, free) VALUES ($1, 11, 1, 'Widgets', true) RETURNING topic_id AS id", [subject]);
    const subtopic = await id("INSERT INTO subtopics (topic_id, number, title) VALUES ($1, 1, 'Widgets') RETURNING subtopic_id AS id", [topic]);
    let first = 0;
    for (const code of ["1.1.1", "1.1.2", "1.1.3", "1.1.4"]) {
      const slo = await id("INSERT INTO slos (subtopic_id, code, text, command_word, level) VALUES ($1, $2, 'A widget line.', 'define', 'remember') RETURNING slo_id AS id", [subtopic, code]);
      first ||= slo;
    }
    crq = await id("INSERT INTO questions (slo_id, type, marks, stem) VALUES ($1, 'crq', 2, 'Describe a widget.') RETURNING question_id AS id", [first]);
    await c.query("INSERT INTO mark_points (question_id, position, text) VALUES ($1, 1, 'it is round'), ($1, 2, 'it is blue')", [crq]);
  });
  [fresh, practised, pending, dated] = await Promise.all([createTestUser(), createTestUser(), createTestUser(), createTestUser()]);
});

afterAll(async () => {
  await deleteRowsOf([fresh, practised, pending, dated]);
  await removeSubject();
});

describe("today", () => {
  it("says what is missing for a student with no data", async () => {
    await as(fresh);
    const result = await callTool("today", {});
    expect(result.structuredContent).toMatchObject({ exam_date: null, days_to_exam: null, weakest: [], this_week: [], waiting_question_ids: [] });
    expect(result.structuredContent.calls_left_today).toBeGreaterThan(0);
    expect(result.content[0]!.text).toContain("No exam date is saved.");
  });

  it("counts down, lists unpractised SLOs first and plans this week", async () => {
    await study(practised);
    await as(practised);
    // Saved as check_answer saves it.
    await withOwner((c) =>
      c.query("INSERT INTO attempts (org_id, user_id, question_id, marks_awarded) VALUES ($1, $2, $3, 0)", [practised.orgId, practised.userId, crq]),
    );
    await withOwner((c) => c.query("UPDATE study_profiles SET exam_date = $2 WHERE user_id = $1", [practised.userId, day(14)]));

    const out = await today();
    expect(out.exam_date).toBe(day(14));
    expect(out.days_to_exam).toBe(14);
    // Three were never practised, so the practised one isn't among the three.
    expect(out.weakest.map((w: { slo: string }) => w.slo)).toEqual(["1.1.2", "1.1.3", "1.1.4"]);
    expect(out.weakest[0]).toMatchObject({ subject: SUBJECT, attempts: 0, percent: null });
    // Four equal SLOs over two weeks, two this week.
    expect(out.this_week).toHaveLength(2);
    expect(out.this_week_more).toBe(0);
    // Someone else's attempts and date are not seen.
    await as(fresh);
    expect(await today()).toMatchObject({ exam_date: null, weakest: [] });
  });

  it("saves an exam date through set_my_profile and keeps it", async () => {
    await as(dated);
    await callTool("set_my_profile", { grade: 10, subjects: ["chemistry"] });
    expect((await callTool("set_my_profile", { exam_date: day(-1) })).isError).toBe(true);
    await callTool("set_my_profile", { exam_date: day(14) });
    // Left out, the saved date stays.
    await callTool("set_my_profile", { grade: 9 });
    expect((await callTool("get_my_profile", {})).structuredContent.profile).toEqual({ grade: 9, subjects: ["chemistry"], exam_date: day(14) });
    expect(await today()).toMatchObject({ exam_date: day(14), days_to_exam: 14 });
  });

  it("names a written answer still waiting to be marked", async () => {
    await study(pending);
    await as(pending);
    await callTool("check_answer", { question_id: crq, answer: "The widget is round." });
    const result = await callTool("today", {});
    expect(result.structuredContent.waiting_question_ids).toEqual([crq]);
    expect(result.content[0]!.text).toContain(`question ${crq}`);
    // An expired one is not waiting.
    await withOwner((c) => c.query("UPDATE marking_checks SET expires_at = now() - interval '1 minute' WHERE user_id = $1", [pending.userId]));
    expect((await today()).waiting_question_ids).toEqual([]);
  });

  it("keeps to the student's own subjects", async () => {
    await as(practised);
    const result = await callTool("today", { subject: "chemistry" });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("this student's profile says");
  });
});
