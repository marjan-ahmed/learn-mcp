import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { saveRecords, type NewRecord } from "../src/answers";
import { forTenant } from "../src/db/tenant";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { addAttempt, deleteRowsOf, givePass, requireDatabase, withOwner } from "./neon";

// Answers that used to be wrong or useless: a search for an SLO by its idea,
// a plan that forgot the saved exam date, and "nothing saved" when there was.

const SUBJECT = "made-up-lookups";
const IDEAS = ["Explain the cracking of long-chain hydrocarbons.", "Define the rate of a reaction.", "List two uses of a catalyst.", "Describe how a catalyst changes the rate of a reaction."];
let ann: TestUser;
let ben: TestUser;

const removeSubject = () => withOwner((c) => c.query("DELETE FROM subjects WHERE slug = $1", [SUBJECT]));
const as = (user: TestUser) => useToken(user.token);
const inDays = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const profile = (user: TestUser, grade: number, examDate: string | null = null) =>
  withOwner((c) =>
    c.query(
      `INSERT INTO study_profiles (org_id, user_id, grade, subjects, exam_date) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (org_id, user_id) DO UPDATE SET grade = excluded.grade, exam_date = excluded.exam_date`,
      [user.orgId, user.userId, grade, [SUBJECT], examDate],
    ),
  );

beforeAll(async () => {
  requireDatabase();
  await removeSubject();
  await withOwner(async (c) => {
    const id = async (sql: string, values: unknown[]) => (await c.query<{ id: number }>(sql, values)).rows[0]!.id;
    const subject = await id("INSERT INTO subjects (level_code, slug, name, config) VALUES ('hssc', $1, 'Made Up', '{}') RETURNING subject_id AS id", [SUBJECT]);
    const topic = await id("INSERT INTO topics (subject_id, grade, number, title, free) VALUES ($1, 11, 1, 'Industry', true) RETURNING topic_id AS id", [subject]);
    const subtopic = await id("INSERT INTO subtopics (topic_id, number, title) VALUES ($1, 1, 'Processes') RETURNING subtopic_id AS id", [topic]);
    for (const [i, text] of IDEAS.entries()) {
      await c.query("INSERT INTO slos (subtopic_id, code, text, command_word, level) VALUES ($1, $2, $3, 'define', 'remember')", [subtopic, `1.1.${i + 1}`, text]);
    }
  });
  [ann, ben] = [await createTestUser(), await createTestUser()];
  await Promise.all([givePass(ann), givePass(ben)]);
});
afterAll(async () => {
  await deleteRowsOf([ann, ben]);
  await removeSubject();
});

describe("find_slo with an idea", () => {
  const find = async (idea?: string) => (await callTool("find_slo", { subject: SUBJECT, ...(idea ? { idea } : {}) })).structuredContent;
  const codes = (r: { slos: { slo: string }[] }) => r.slos.map((s) => s.slo);

  it("returns the SLO that has it, in any form of the word, and counts the rest", async () => {
    as(ann);
    const one = await find("crack");
    expect(codes(one)).toEqual(["1.1.1"]);
    expect(one).toMatchObject({ idea_found: true, not_shown: 3 });
  });

  it("puts the SLO with most of the words first", async () => {
    as(ann);
    expect(codes(await find("catalysts and reaction rates"))).toEqual(["1.1.4", "1.1.2"]);
  });

  it("gives the whole list when no SLO has the words, or only filler was sent, and says which", async () => {
    as(ann);
    for (const idea of ["photosynthesis", "what is the"]) {
      const none = await find(idea);
      expect(codes(none)).toHaveLength(4);
      expect(none).toMatchObject({ idea_found: false, not_shown: 0 });
    }
    expect(await find()).toMatchObject({ idea_found: null, not_shown: 0 });
  });

  it("asks for a subject instead of ignoring the idea", async () => {
    as(ann);
    expect((await callTool("find_slo", { idea: "cracking" })).content[0]!.text).toContain("Nothing was searched");
  });
});

describe("revision_plan", () => {
  const plan = async (args = {}) => (await callTool("revision_plan", { subject: SUBJECT, ...args })) as { content: { text: string }[]; structuredContent: { exam_date: string | null } };

  it("runs to the saved exam date, and to a date given now over it", async () => {
    as(ann);
    await profile(ann, 11, inDays(70));
    const saved = await plan();
    expect(saved.structuredContent.exam_date).toBe(inDays(70));
    expect(saved.content[0]!.text).toContain("Revision plan over 10 week(s)");
    const given = await plan({ exam_date: inDays(14) });
    expect(given.structuredContent.exam_date).toBe(inDays(14));
    expect(given.content[0]!.text).toContain("Revision plan over 2 week(s)");
  });

  it("says so when it falls back to four weeks", async () => {
    as(ann);
    await profile(ann, 11, inDays(-3));
    const passed = await plan();
    expect(passed.structuredContent.exam_date).toBeNull();
    expect(passed.content[0]!.text).toContain("has passed");
    await profile(ann, 11);
    expect((await plan()).content[0]!.text).toContain("No exam date is saved");
  });
});

describe("my_mistakes", () => {
  const record = (grade: number, marks: number | null, my_answer: string): NewRecord => ({ source: "practice", subject: SUBJECT, grade, slo: "1.1.1", question_type: "crq", stem: "Q", my_answer, right_answer: null, feedback: null, marks_awarded: marks, marks_total: 2 });
  const mistakes = async (args = {}) => (await callTool("my_mistakes", args)) as { isError?: boolean; content: { text: string }[]; structuredContent: { records: { my_answer: string }[]; left_out: unknown } };
  const wrote = (r: { structuredContent: { records: { my_answer: string }[] } }) => r.structuredContent.records.map((x) => x.my_answer);

  it("tells a student who moved up about the answers from their old part, and opens them", async () => {
    await forTenant(ben, (c) => saveRecords(c, ben, [record(11, 0, "old part, lost"), record(11, 2, "old part, full marks")]));
    await profile(ben, 12);
    as(ben);
    const now = await mistakes();
    expect(wrote(now)).toEqual([]);
    expect(now.content[0]!.text).not.toContain("Nothing is saved");
    expect(now.structuredContent.left_out).toEqual({ full_marks: 0, other_parts: [{ grade: 11, part: "HSSC Part I", answers: 1 }] });
    expect(wrote(await mistakes({ grade: 11 }))).toEqual(["old part, lost"]);
  });

  it("counts full marks it left out, and calls an unmarked answer unmarked", async () => {
    await forTenant(ben, (c) => saveRecords(c, ben, [record(12, 2, "full"), record(12, null, "waiting")]));
    as(ben);
    const now = await mistakes();
    expect(wrote(now)).toEqual(["waiting"]);
    expect(now.structuredContent.left_out).toMatchObject({ full_marks: 1 });
    expect(now.content[0]!.text).toContain("not marked yet");
  });

  it("never shows or counts another student's answers", async () => {
    await withOwner((c) => c.query("DELETE FROM study_profiles WHERE user_id = $1", [ann.userId]));
    as(ann);
    for (const args of [{}, { grade: 11 }, { only_lost: false }]) {
      const hers = await mistakes(args);
      expect(hers.structuredContent).toMatchObject({ records: [], left_out: { full_marks: 0, other_parts: [] } });
      expect(hers.content[0]!.text).toContain("Nothing is saved");
    }
  });
});

describe("my_progress", () => {
  const progress = async (args = {}) => (await callTool("my_progress", args)) as { isError?: boolean; content: { text: string }[]; structuredContent: { slos: { slo: string }[]; elsewhere: unknown[] } };
  const codes = (r: { structuredContent: { slos: { slo: string }[] } }) => r.structuredContent.slos.map((s) => s.slo);

  it("says which other part and subject hold marks, and opens them", async () => {
    // test-subject is SSC Part II (test/neon.ts); Ben's profile is HSSC Part II.
    await addAttempt(ben, { slo: "slo-lookups", marks: 1 });
    as(ben);
    const now = await progress();
    expect(codes(now)).toEqual([]);
    expect(now.structuredContent.elsewhere).toEqual([{ subject: "test-subject", grade: 10, part: "SSC Part II", slos: 1 }]);
    expect(now.content[0]!.text).toContain("Also saved");
    const old = await progress({ grade: 10 });
    expect(codes(old)).toEqual(["slo-lookups"]);
    expect(old.content[0]!.text).toContain("test-subject, SSC Part II, SLO slo-lookups");
    expect(old.structuredContent.elsewhere).toEqual([]);
  });

  it("never counts another student's marks", async () => {
    as(ann);
    for (const args of [{}, { grade: 11 }, { grade: 10 }]) expect((await progress(args)).structuredContent).toMatchObject({ slos: [], elsewhere: [] });
  });
});
