import type { Client } from "pg";
import { z } from "zod";
import catalog from "../content/catalog.json";
import type { Self } from "./db/tenant";
import { daysUntil } from "./revision";

// A student's class and subjects. The choices are data (content/catalog.json),
// so a new subject is no new code.

export const CLASSES = catalog.classes;
export const SUBJECTS = catalog.subjects;

// What is saved. A saved exam date may since have passed, so only new input is
// held to the future.
export const ProfileSchema = z.strictObject({
  grade: z.number().int().min(9).max(12).describe("9 is SSC Part I, 10 is SSC Part II, 11 is HSSC Part I, 12 is HSSC Part II."),
  subjects: z
    .array(z.enum(SUBJECTS.map((s) => s.slug) as [string, ...string[]]))
    .min(1)
    .max(SUBJECTS.length)
    .describe("Every subject the person wants to study."),
  exam_date: z.iso.date().optional().describe("The day of the person's exam as YYYY-MM-DD, in the future. Left out, the saved date stays."),
  skip_topic_test: z.boolean().optional().describe("True when the person skipped the short test that comes after a topic. It is kept for a week. False clears it."),
});
export const ProfileInputSchema = ProfileSchema.extend({
  exam_date: ProfileSchema.shape.exam_date
    .unwrap()
    .refine((d) => daysUntil(d, new Date()) >= 1, "The exam date must be after today.")
    .optional()
    .describe("The day of the person's exam as YYYY-MM-DD, in the future. Left out, the saved date stays."),
});
export type Profile = z.infer<typeof ProfileSchema>;

// A skip lasts a week. Then the test after a topic is the next step again.
const COLUMNS = "grade, subjects, to_char(exam_date, 'YYYY-MM-DD') AS exam_date, coalesce(tests_skipped_at > now() - interval '7 days', false) AS skipped";
type Row = { grade: number; subjects: string[]; exam_date: string | null; skipped: boolean };
const profileOf = ({ exam_date, skipped, ...rest }: Row): Profile => ({ ...rest, ...(exam_date ? { exam_date } : {}), ...(skipped ? { skip_topic_test: true } : {}) });

export async function readProfile(client: Client, who: Self): Promise<Profile | null> {
  const { rows } = await client.query<Row>(`SELECT ${COLUMNS} FROM study_profiles WHERE org_id = $1 AND user_id = $2`, [who.orgId, who.userId]);
  return rows[0] ? profileOf(rows[0]) : null;
}

// `skip` is what was asked for now, not what is saved: saving anything else mustn't
// start the week again.
export async function saveProfile(client: Client, who: Self, profile: Profile, skip?: boolean): Promise<Profile> {
  const subjects = [...new Set(profile.subjects)];
  const { rows } = await client.query<Row>(
    `INSERT INTO study_profiles (org_id, user_id, grade, subjects, exam_date, tests_skipped_at) VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::boolean THEN now() END)
     ON CONFLICT (org_id, user_id) DO UPDATE SET grade = excluded.grade, subjects = excluded.subjects,
       exam_date = coalesce(excluded.exam_date, study_profiles.exam_date), updated_at = now(),
       tests_skipped_at = CASE WHEN $6::boolean IS NULL THEN study_profiles.tests_skipped_at ELSE excluded.tests_skipped_at END
     RETURNING ${COLUMNS}`,
    [who.orgId, who.userId, profile.grade, subjects, profile.exam_date ?? null, skip ?? null],
  );
  return profileOf(rows[0]!);
}
