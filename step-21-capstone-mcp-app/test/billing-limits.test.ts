import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteRowsOf, givePass, requireDatabase, withOwner } from "./neon";

// The plan check, on a made-up subject with one free chapter and one paid one.

const SUBJECT = "made-up-billing";
const made: TestUser[] = [];
const questions: Record<"free" | "paid", number> = { free: 0, paid: 0 };

async function student(): Promise<TestUser> {
  const user = await createTestUser();
  made.push(user);
  useToken(user.token);
  return user;
}
const spend = (user: TestUser, calls: number) =>
  withOwner((c) =>
    c.query(
      `INSERT INTO usage_counters (org_id, user_id, kind, window_start, calls)
       VALUES ($1, $2, 'day', date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi', $3)
       ON CONFLICT (org_id, user_id, kind, window_start) DO UPDATE SET calls = excluded.calls`,
      [user.orgId, user.userId, calls],
    ),
  );
// One explanation and one finished short test: what a student has to have had
// before Slate names a price.
const studied = (user: TestUser) =>
  withOwner(async (c) => {
    await c.query("INSERT INTO audit_log (org_id, user_id, tool, outcome, request_id, duration_ms) VALUES ($1, $2, 'explain_slo', 'ok', 'test', 1)", [user.orgId, user.userId]);
    await c.query(
      `INSERT INTO practice_states (org_id, user_id, slo_id, state, last_test, finished_at, tests_finished)
       SELECT $1, $2, q.slo_id, 'passed', gen_random_uuid(), now(), 1 FROM questions q WHERE q.question_id = $3`,
      [user.orgId, user.userId, questions.free],
    );
  });
const removeSubject = () =>
  withOwner(async (c) => {
    await c.query("DELETE FROM attempts WHERE question_id = ANY ($1)", [Object.values(questions)]);
    await c.query("DELETE FROM subjects WHERE slug = $1", [SUBJECT]);
  });

beforeAll(async () => {
  requireDatabase();
  await removeSubject();
  await withOwner(async (c) => {
    const id = async (sql: string, values: unknown[]) => (await c.query<{ id: number }>(sql, values)).rows[0]!.id;
    const subject = await id("INSERT INTO subjects (level_code, slug, name, config) VALUES ('ssc', $1, 'Made Up', '{}') RETURNING subject_id AS id", [SUBJECT]);
    for (const [kind, number] of [["free", 1], ["paid", 2]] as const) {
      const topic = await id("INSERT INTO topics (subject_id, grade, number, title, free) VALUES ($1, 10, $2, $3, $4) RETURNING topic_id AS id", [subject, number, `The ${kind} one`, kind === "free"]);
      const subtopic = await id("INSERT INTO subtopics (topic_id, number, title) VALUES ($1, 1, 'x') RETURNING subtopic_id AS id", [topic]);
      const slo = await id("INSERT INTO slos (subtopic_id, code, text, command_word, level) VALUES ($1, $2, 'x', 'define', 'remember') RETURNING slo_id AS id", [subtopic, `${number}.1.1`]);
      questions[kind] = await id("INSERT INTO questions (slo_id, type, marks, stem) VALUES ($1, 'crq', 2, $2) RETURNING question_id AS id", [slo, `A ${kind} question`]);
    }
  });
});
afterAll(async () => {
  await removeSubject();
  await deleteRowsOf(made);
});

describe("calls a day", () => {
  it("lets twenty calls at once take only the calls that are left", async () => {
    const user = await student();
    await spend(user, 15);
    const results = await Promise.all(Array.from({ length: 20 }, () => callTool("get_my_profile", {})));
    expect(results.filter((r) => !r.isError)).toHaveLength(5);
    const refused = results.find((r) => r.isError)!;
    expect(refused.content[0]!.text).toMatch(/used all 20 calls the Free plan includes today.*midnight in Pakistan/s);
    // The way out still works, and isn't counted.
    expect((await callTool("get_my_plan", {})).structuredContent.calls_today).toMatchObject({ used: 20, limit: 20 });
    // A paid plan counts from the very next call.
    await givePass(user);
    expect((await callTool("get_my_profile", {})).isError).toBeFalsy();
  });

  it("counts each student alone", async () => {
    await spend(await student(), 20);
    await student();
    expect((await callTool("get_my_profile", {})).isError).toBeFalsy();
  });

  it("goes back to Free when the 30 days end", async () => {
    const user = await student();
    await givePass(user);
    await withOwner((c) => c.query("UPDATE org_passes SET starts_at = now() - interval '31 days', ends_at = now() - interval '1 day' WHERE org_id = $1", [user.orgId]));
    expect((await callTool("get_my_plan", {})).structuredContent).toMatchObject({ plan: "free", paid_until: null });
  });
});

describe("when Slate names its price", () => {
  const PRICE = /Rs \d|499|\bpass\b/;
  const limited = async () => (await callTool("get_my_profile", {})).content[0]!.text;
  const locked = async () => (await callTool("practice_question", { subject: SUBJECT, slo: "2.1.1" })).content[0]!.text;

  it("never does before one explanation and one finished short test", async () => {
    const user = await student();
    await spend(user, 20);
    expect(await limited()).not.toMatch(PRICE);
    expect(await locked()).not.toMatch(PRICE);
    // An explanation alone isn't enough.
    await withOwner((c) => c.query("INSERT INTO audit_log (org_id, user_id, tool, outcome, request_id, duration_ms) VALUES ($1, $2, 'explain_slo', 'ok', 'test', 1)", [user.orgId, user.userId]));
    expect(await limited()).not.toMatch(PRICE);
  });

  it("does it once a day, after what they did and what opens next", async () => {
    const user = await student();
    await studied(user);
    await spend(user, 20);
    expect(await limited()).toMatch(/finished a short test on 1 syllabus point.*every chapter.*Rs 499 for 30 days.*does not renew by itself.*no refunds/s);
    expect(await limited()).not.toMatch(/Rs 499/);
    expect(await locked()).not.toMatch(/Rs 499/);
  });

  it("names the locked chapter as what opens next", async () => {
    await studied(await student());
    expect(await locked()).toMatch(/opens next: Topic 2 \(The paid one\).*Rs 499/s);
  });

  it("counts only this student's own work", async () => {
    await studied(await student());
    await spend(await student(), 20);
    expect(await limited()).not.toMatch(PRICE);
  });

  it("marks an answer even when the day's calls are used", async () => {
    const user = await student();
    await studied(user);
    await spend(user, 20);
    const marked = await callTool("check_answer", { question_id: questions.free, answer: "x" });
    expect(JSON.stringify(marked)).not.toMatch(/plan_limit_reached|Rs 499|used all/);
  });
});

describe("chapters", () => {
  it("opens the first one on Free and says the other is locked, without using a call", async () => {
    await student();
    const open = await callTool("practice_question", { subject: SUBJECT, slo: "1.1.1" });
    expect(open.content.map((c) => c.text).join()).toContain("A free question");
    const locked = await callTool("practice_question", { subject: SUBJECT, slo: "2.1.1" });
    expect(locked.isError).toBe(true);
    expect(locked.content[0]!.text).toMatch(/Topic 2 \(The paid one\) is not in the Free plan.*Topic 1/s);
    expect(JSON.stringify(locked)).not.toContain("A paid question");
    expect((await callTool("get_my_plan", {})).structuredContent.calls_today.used).toBe(1);
  });

  it("notes what Free left out when no chapter was named", async () => {
    await student();
    const any = await callTool("practice_question", { subject: SUBJECT });
    expect(any.content.at(-1)!.text).toMatch(/only Topic 1.*Topic 2/s);
    expect(any.content[0]!.text).not.toContain("A paid question");
  });

  it("opens every chapter on a paid plan", async () => {
    await givePass(await student());
    const paid = await callTool("practice_question", { subject: SUBJECT, slo: "2.1.1" });
    expect(paid.content.map((c) => c.text).join()).toContain("A paid question");
  });

  it("is locked in the database too, except for a question already answered", async () => {
    const user = await student();
    const see = () => forTenant(user, async (c) => (await c.query("SELECT question_id FROM questions WHERE question_id = ANY ($1)", [Object.values(questions)])).rows.map((r) => r.question_id));
    expect(await see()).toEqual([questions.free]);
    await withOwner((c) => c.query("INSERT INTO attempts (org_id, user_id, question_id, marks_awarded) VALUES ($1, $2, $3, 1)", [user.orgId, user.userId, questions.paid]));
    expect((await see()).sort()).toEqual(Object.values(questions).sort());
  });
});
