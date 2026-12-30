import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestUser, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteRowsOf, requireDatabase, testQuestion, withOwner } from "./neon";

// SECURITY.md, risk 5: keeping more about a student than Slate needs. Every
// column that can hold something about a person is written down here, so a new
// one fails until somebody has decided it is needed and changed the privacy page.

const NEON = {
  answer_records: "expires_at feedback grade marks_awarded marks_total my_answer number org_id question_type record_id recorded_at right_answer slo source stem subject test_id user_id",
  attempts: "attempt_id attempted_at marks_awarded org_id question_id user_id",
  audit_log: "arg_keys at code duration_ms id org_id outcome request_id tool user_id",
  checkouts: "amount_paisa checkout_id created_at expires_at org_id plan seats user_id",
  confirmations: "args code expires_at org_id tool used user_id",
  marking_checks: "answer_hash expires_at org_id question_id user_id",
  org_passes: "ends_at org_id pass_id plan reference revoked_at source starts_at",
  payment_events: "event_id org_id outcome received_at tracker type user_id",
  payments: "checkout_id created_at method org_id settled_at status tracker user_id",
  practice_states: "finished_at last_test org_id slo_id state tests_finished user_id weak_results",
  seats: "code created_at expires_at org_id redeemed_at reference revoked_at user_id",
  slo_drawings: "drawn_at expires_at level made_by org_id slo subject user_id visual",
  study_profiles: "exam_date grade org_id subjects tests_skipped_at updated_at user_id",
  usage_counters: "calls kind org_id user_id window_start",
};
const SIGN_IN = {
  user: "createdAt email emailVerified id image name updatedAt",
  session: "activeOrganizationId createdAt expiresAt id ipAddress token updatedAt userAgent userId",
};

const ANSWER = "Zebra-crossing is a point, number 8841200917.";
let ann: TestUser;
let question = 0;
let point = 0;

beforeAll(async () => {
  requireDatabase();
  ann = await createTestUser();
  question = await testQuestion("slo-kept-data");
  point = await withOwner(async (c) => (await c.query("INSERT INTO mark_points (question_id, position, text) VALUES ($1, 1, 'a point') RETURNING mark_point_id AS id", [question])).rows[0].id);
});
afterAll(async () => {
  await deleteRowsOf([ann]);
  await withOwner((c) => c.query("DELETE FROM questions WHERE question_id = $1", [question]));
});

// Everything the database holds about Ann, as text.
const allRows = () =>
  withOwner(async (c) => {
    const found: Record<string, string> = {};
    for (const table of Object.keys(NEON)) found[table] = JSON.stringify((await c.query(`SELECT * FROM ${table} WHERE ${NEON[table as keyof typeof NEON].includes("user_id") ? "user_id" : "org_id"} = $1`, [NEON[table as keyof typeof NEON].includes("user_id") ? ann.userId : ann.orgId])).rows);
    return found;
  });

describe("what Slate can store about a person", () => {
  it("is only these columns in Neon", async () => {
    const { rows } = await withOwner((c) =>
      c.query<{ t: string; cols: string }>(
        `SELECT table_name AS t, string_agg(column_name, ' ' ORDER BY column_name COLLATE "C") AS cols FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name IN (
            SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables b USING (table_schema, table_name)
             WHERE c.table_schema = 'public' AND b.table_type = 'BASE TABLE' AND c.column_name IN ('user_id', 'org_id'))
          GROUP BY 1`,
      ),
    );
    expect(Object.fromEntries(rows.map((r) => [r.t, r.cols]))).toEqual(NEON);
  });

  it("is only these columns for sign-in, where photo, address and browser stay empty", async () => {
    for (const [table, cols] of Object.entries(SIGN_IN)) {
      const { results } = await env.DB.prepare(`SELECT name FROM pragma_table_info('${table}')`).all<{ name: string }>();
      expect(results.map((r) => r.name).sort().join(" "), table).toBe(cols);
    }
    // test/signin.test.ts checks that image, ipAddress and userAgent are null.
  });
});

describe("a student's own words", () => {
  it("are only in answer_records, for 12 months, and in no log line or other table", async () => {
    const lines: string[] = [];
    const spies = (["log", "warn", "error"] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a) => void lines.push(a.map(String).join(" "))));
    useToken(ann.token);
    expect((await callTool("check_answer", { question_id: question, answer: ANSWER })).structuredContent.status).toBe("award_points");
    const waiting = await allRows();
    const done = await callTool("check_answer", { question_id: question, answer: ANSWER, awards: [{ point_id: point, quote: "Zebra-crossing is a point" }] });
    spies.forEach((s) => s.mockRestore());

    expect(done.structuredContent.status).toBe("marked");
    // Only a hash waits between the two calls, and it goes once the answer is marked.
    expect(JSON.parse(waiting.marking_checks!)).toHaveLength(1);
    const kept = await allRows();
    expect(kept.marking_checks).toBe("[]");
    expect(JSON.parse(kept.attempts!)).toHaveLength(1);
    expect(lines.join("\n")).toContain('"tool":"check_answer"');
    // Kept once, in the one table made for it, and with an end date.
    const mine = JSON.parse(kept.answer_records!);
    expect(mine).toHaveLength(1);
    expect(mine[0].my_answer).toBe(ANSWER);
    expect(new Date(mine[0].expires_at).getTime()).toBeGreaterThan(Date.now() + 360 * 864e5);
    const { answer_records: _kept, ...others } = kept;
    expect(JSON.stringify([waiting, others, lines])).not.toMatch(/zebra|8841200917/i);
  });

  it("come back through my_mistakes for an MCQ and a written answer, and my_progress points there", async () => {
    const wrote = "My own wrong words.";
    // An MCQ needs its options in the same transaction, so make it in one.
    const made = await withOwner(async (c) => {
      await c.query("BEGIN");
      const id = (await c.query("INSERT INTO questions (slo_id, type, marks, stem) SELECT slo_id, 'mcq', 1, 'Pick one' FROM questions WHERE question_id = $1 RETURNING question_id AS id", [question])).rows[0].id;
      await c.query("INSERT INTO question_options (question_id, label, text, is_key) VALUES ($1,'A','a',true),($1,'B','b',false),($1,'C','c',false),($1,'D','d',false)", [id]);
      await c.query("COMMIT");
      return id as number;
    });
    useToken(ann.token);
    try {
      expect((await callTool("check_answer", { question_id: made, answer: "B" })).structuredContent.status).toBe("marked");
      await callTool("check_answer", { question_id: question, answer: wrote });
      expect((await callTool("check_answer", { question_id: question, answer: wrote, awards: [] })).structuredContent.status).toBe("marked");
      const { records } = (await callTool("my_mistakes", {})).structuredContent;
      expect(records.slice(0, 2)).toMatchObject([{ question_type: "crq", part: "SSC Part II", my_answer: wrote, marks_awarded: 0 }, { question_type: "mcq", my_answer: "B", marks_awarded: 0 }]);
      const progress = await callTool("my_progress", {});
      expect(progress.structuredContent.note).toContain("my_mistakes");
      expect(progress.content[0]!.text).toContain("my_mistakes");
    } finally {
      await withOwner(async (c) => {
        await c.query("DELETE FROM attempts WHERE question_id = $1", [made]);
        await c.query("DELETE FROM questions WHERE question_id = $1", [made]);
      });
    }
  });
});
