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
});
export const ProfileInputSchema = ProfileSchema.extend({
  exam_date: ProfileSchema.shape.exam_date
    .unwrap()
    .refine((d) => daysUntil(d, new Date()) >= 1, "The exam date must be after today.")
    .optional()
    .describe("The day of the person's exam as YYYY-MM-DD, in the future. Left out, the saved date stays."),
});
export type Profile = z.infer<typeof ProfileSchema>;

const EXAM_DATE = "to_char(exam_date, 'YYYY-MM-DD') AS exam_date";
type Row = { grade: number; subjects: string[]; exam_date: string | null };
const profileOf = ({ exam_date, ...rest }: Row): Profile => (exam_date ? { ...rest, exam_date } : rest);

export async function readProfile(client: Client, who: Self): Promise<Profile | null> {
  const { rows } = await client.query<Row>(`SELECT grade, subjects, ${EXAM_DATE} FROM study_profiles WHERE org_id = $1 AND user_id = $2`, [who.orgId, who.userId]);
  return rows[0] ? profileOf(rows[0]) : null;
}

export async function saveProfile(client: Client, who: Self, profile: Profile): Promise<Profile> {
  const subjects = [...new Set(profile.subjects)];
  const { rows } = await client.query<Row>(
    `INSERT INTO study_profiles (org_id, user_id, grade, subjects, exam_date) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (org_id, user_id) DO UPDATE SET grade = excluded.grade, subjects = excluded.subjects,
       exam_date = coalesce(excluded.exam_date, study_profiles.exam_date), updated_at = now()
     RETURNING grade, subjects, ${EXAM_DATE}`,
    [who.orgId, who.userId, profile.grade, subjects, profile.exam_date ?? null],
  );
  return profileOf(rows[0]!);
}
