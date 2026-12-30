import type { Client } from "pg";
import { z } from "zod";
import { partName } from "./class-lock";
import type { Self } from "./db/tenant";

// What a student wrote and how it went, kept for 12 months so they can find their
// own mistakes (migration 0020). It is the student's own writing: it is read only
// for the person who wrote it, never logged (src/redact.ts), and delete_my_data
// removes it. Marks that count toward progress still come only from attempts.

export const KEEP = "12 months";

export type NewRecord = {
  source: "practice" | "test";
  test_id?: string;
  number?: number;
  subject: string;
  grade: number;
  slo: string;
  question_type: "mcq" | "crq" | "erq";
  stem: string;
  my_answer: string;
  right_answer: string | null;
  feedback: string | null;
  marks_awarded: number | null;
  marks_total: number;
};

const cut = (s: string | null, max: number) => (s === null ? null : s.slice(0, max));

// Saves records, and first drops this person's expired ones. A test question
// sent twice is kept once.
export async function saveRecords(c: Client, who: Self, records: NewRecord[]): Promise<number> {
  await c.query("DELETE FROM answer_records WHERE org_id = $1 AND user_id = $2 AND expires_at < now()", [who.orgId, who.userId]);
  let saved = 0;
  for (const r of records) {
    const { rowCount } = await c.query(
      `INSERT INTO answer_records (org_id, user_id, source, test_id, number, subject, grade, slo, question_type, stem, my_answer, right_answer, feedback, marks_awarded, marks_total)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       ON CONFLICT DO NOTHING`,
      [who.orgId, who.userId, r.source, r.test_id ?? null, r.number ?? null, r.subject, r.grade, r.slo, r.question_type, cut(r.stem, 1500), cut(r.my_answer, 4000), cut(r.right_answer, 1500), cut(r.feedback, 1500), r.marks_awarded, r.marks_total],
    );
    saved += rowCount ?? 0;
  }
  return saved;
}

export const RecordSchema = z.object({
  recorded_at: z.string().describe("ISO 8601 time."),
  source: z.enum(["practice", "test"]),
  subject: z.string(),
  grade: z.number(),
  part: z.string().describe("Such as SSC Part II."),
  slo: z.string(),
  question_type: z.enum(["mcq", "crq", "erq"]),
  stem: z.string(),
  my_answer: z.string().describe("The student's own words, as they wrote them."),
  right_answer: z.string().nullable(),
  feedback: z.string().nullable().describe("Why marks were lost."),
  marks_awarded: z.number().nullable().describe("Null for a written answer in a test that hasn't been marked."),
  marks_total: z.number(),
});
export type SavedRecord = z.infer<typeof RecordSchema>;

export const MAX_RECORDS = 20;

export type RecordFilter = { subject?: string; grade?: number; slo?: string; only_lost: boolean };

// only_lost leaves out full marks. An answer nobody has marked yet stays in.
const LOST = "(marks_awarded IS NULL OR marks_awarded < marks_total)";

// This person's records, newest first.
export async function listRecords(c: Client, who: Self, f: RecordFilter): Promise<SavedRecord[]> {
  const { rows } = await c.query<Omit<SavedRecord, "part">>(
    `SELECT to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS recorded_at, source, subject, grade::int, slo, question_type,
            stem, my_answer, right_answer, feedback, marks_awarded::int, marks_total::int
       FROM answer_records
      WHERE org_id = $1 AND user_id = $2 AND expires_at >= now()
        AND ($3::text IS NULL OR subject = $3) AND ($4::int IS NULL OR grade = $4) AND ($5::text IS NULL OR slo = $5)
        AND (NOT $6::boolean OR ${LOST})
      ORDER BY recorded_at DESC
      LIMIT ${MAX_RECORDS + 1}`,
    [who.orgId, who.userId, f.subject ?? null, f.grade ?? null, f.slo ?? null, f.only_lost],
  );
  // Given only "grade 10", ChatGPT called it "HSSC Part I", so the name goes with it.
  return rows.map((r) => ({ ...r, part: partName(r.grade) }));
}

export const OtherRecordsSchema = z.object({
  full_marks: z.number().describe("Saved answers that fit the request but earned full marks, so they were left out."),
  other_parts: z.array(z.object({ grade: z.number(), part: z.string(), answers: z.number() })).describe("Saved answers from another part, which the grade input opens."),
});
export type OtherRecords = z.infer<typeof OtherRecordsSchema>;

// What the filter left out, so "nothing here" is never taken for "nothing saved".
export async function otherRecords(c: Client, who: Self, f: RecordFilter): Promise<OtherRecords> {
  const { rows } = await c.query<{ grade: number; lost: number; full: number }>(
    `SELECT grade::int, count(*) FILTER (WHERE ${LOST})::int AS lost, count(*) FILTER (WHERE NOT ${LOST})::int AS full
       FROM answer_records
      WHERE org_id = $1 AND user_id = $2 AND expires_at >= now()
        AND ($3::text IS NULL OR subject = $3) AND ($4::text IS NULL OR slo = $4)
      GROUP BY grade ORDER BY grade`,
    [who.orgId, who.userId, f.subject ?? null, f.slo ?? null],
  );
  const mine = (g: number) => f.grade === undefined || g === f.grade;
  return {
    full_marks: f.only_lost ? rows.filter((r) => mine(r.grade)).reduce((n, r) => n + r.full, 0) : 0,
    other_parts: rows
      .filter((r) => !mine(r.grade))
      .map((r) => ({ grade: r.grade, part: partName(r.grade), answers: f.only_lost ? r.lost : r.lost + r.full }))
      .filter((r) => r.answers > 0),
  };
}

export function recordLines(r: SavedRecord): string {
  const marks = r.marks_awarded === null ? `not marked yet, out of ${r.marks_total}` : `${r.marks_awarded}/${r.marks_total}`;
  return [
    `- ${r.subject}, ${r.part}, SLO ${r.slo}, ${r.question_type.toUpperCase()}, ${marks} (${r.recorded_at.slice(0, 10)}, ${r.source === "test" ? "a test" : "practice"})`,
    `  Question: ${r.stem}`,
    `  You wrote: ${r.my_answer || "(left blank)"}`,
    r.right_answer ? `  Right answer: ${r.right_answer}` : "",
    r.feedback ? `  Why marks were lost: ${r.feedback}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
