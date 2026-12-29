import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ORG_CLAIM } from "../src/auth/claims";
import { createTestUser, signAccessToken, type TestUser } from "./auth";
import { callConfirmed, callTool, useToken } from "./mcp";
import { deleteRowsOf, givePass, requireDatabase, withOwner } from "./neon";

// Short tests as practice: kept for each SLO, never as marks, and only for the
// person who sat them. On a made-up subject.

const SUBJECT = "made-up-practice";
let ann: TestUser;
let ben: TestUser;

vi.setConfig({ testTimeout: 300_000 });
const as = async (who: TestUser) => useToken(await signAccessToken({ sub: who.userId, [ORG_CLAIM]: who.orgId, scope: "mcp:read mcp:write" }));
const removeSubject = () => withOwner((c) => c.query("DELETE FROM subjects WHERE slug = $1", [SUBJECT]));
const save = (test_id: string, results: { slo: string; right: number; answered: number }[]) => callTool("save_practice", { test_id, subject: SUBJECT, grade: 11, results });
const plan = async () => (await callTool("revision_plan", { subject: SUBJECT })).structuredContent;

beforeAll(async () => {
  requireDatabase();
  await removeSubject();
  await withOwner(async (c) => {
    const id = async (sql: string, values: unknown[]) => (await c.query<{ id: number }>(sql, values)).rows[0]!.id;
    const subject = await id("INSERT INTO subjects (level_code, slug, name, config) VALUES ('hssc', $1, 'Made Up', '{}') RETURNING subject_id AS id", [SUBJECT]);
    for (const topic of [1, 2, 3]) {
      const t = await id("INSERT INTO topics (subject_id, grade, number, title, free) VALUES ($1, 11, $2, 'Widgets', true) RETURNING topic_id AS id", [subject, topic]);
      const st = await id("INSERT INTO subtopics (topic_id, number, title) VALUES ($1, 1, 'Widgets') RETURNING subtopic_id AS id", [t]);
      for (const n of [1, 2, 3]) await c.query("INSERT INTO slos (subtopic_id, code, text, command_word, level) VALUES ($1, $2, 'A widget line.', 'define', 'remember')", [st, `${topic}.1.${n}`]);
    }
  });
  [ann, ben] = await Promise.all([createTestUser(), createTestUser()]);
  await Promise.all([givePass(ann), givePass(ben)]);
});

afterAll(async () => {
  await deleteRowsOf([ann, ben]);
  await removeSubject();
});

describe("a short test's result", () => {
  it("is kept once per test, apart from the marks, and moves an SLO up after two weak results", async () => {
    await as(ann);
    const first = crypto.randomUUID();
    const weak = [{ slo: "3.1.3", right: 0, answered: 1 }];
    expect((await save(first, weak)).structuredContent.states).toEqual([{ slo: "3.1.3", state: "weak" }]);
    // The card sends it again.
    await save(first, weak);
    expect((await plan()).weeks[0].slos[0].slo).toBe("1.1.1");
    await save(crypto.randomUUID(), weak);
    expect((await plan()).weeks[0].slos[0]).toMatchObject({ slo: "3.1.3", why: "no marks yet, weak in 2 short tests" });

    const progress = await callTool("my_progress", { subject: SUBJECT });
    expect(progress.structuredContent).toMatchObject({ slos: [], practice: [{ slo: "3.1.3", state: "weak", weak_results: 2 }] });
    expect(progress.content[0]!.text).toContain("practice and not marks");
    const marks = await withOwner((c) => c.query("SELECT 1 FROM attempts WHERE user_id = $1", [ann.userId]));
    expect(marks.rowCount).toBe(0);
    // Two finished tests, though three results were sent.
    const kept = await withOwner((c) => c.query("SELECT tests_finished FROM practice_states WHERE user_id = $1", [ann.userId]));
    expect(kept.rows).toEqual([{ tests_finished: 2 }]);
  });

  it("is seen by nobody else", async () => {
    await as(ben);
    expect((await callTool("my_progress", { subject: SUBJECT })).structuredContent.practice).toEqual([]);
    expect((await plan()).weeks[0].slos[0].slo).toBe("1.1.1");
  });

  it("refuses a result that can't be right", async () => {
    await as(ben);
    expect((await save(crypto.randomUUID(), [{ slo: "1.1.1", right: 3, answered: 2 }])).isError).toBe(true);
  });

  it("lets the plan suggest a specimen exam only after several topics", async () => {
    await as(ben);
    const good = (topic: number) => [1, 2, 3].map((n) => ({ slo: `${topic}.1.${n}`, right: 2, answered: 2 }));
    await save(crypto.randomUUID(), [...good(1), ...good(2)]);
    expect((await plan()).specimen_topics).toEqual([]);
    await save(crypto.randomUUID(), good(3));
    expect((await plan()).specimen_topics).toEqual([1, 2, 3]);
  });

  it("goes when the student deletes their records", async () => {
    await as(ben);
    await callConfirmed("delete_my_data", {});
    expect((await callTool("my_progress", { subject: SUBJECT })).structuredContent.practice).toEqual([]);
  });
});
