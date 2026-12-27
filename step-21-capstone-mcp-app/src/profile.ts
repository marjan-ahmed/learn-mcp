import type { Client } from "pg";
import { z } from "zod";
import catalog from "../content/catalog.json";
import type { Self } from "./db/tenant";

// A student's class and subjects. The choices are data (content/catalog.json),
// so a new subject is no new code.

export const CLASSES = catalog.classes;
export const SUBJECTS = catalog.subjects;

export const ProfileInputSchema = z.strictObject({
  grade: z.number().int().min(9).max(12).describe("9 is SSC Part I, 10 is SSC Part II, 11 is HSSC Part I, 12 is HSSC Part II."),
  subjects: z
    .array(z.enum(SUBJECTS.map((s) => s.slug) as [string, ...string[]]))
    .min(1)
    .max(SUBJECTS.length)
    .describe("Every subject the person wants to study."),
});
export type Profile = z.infer<typeof ProfileInputSchema>;

export async function readProfile(client: Client, who: Self): Promise<Profile | null> {
  const { rows } = await client.query<Profile>("SELECT grade, subjects FROM study_profiles WHERE org_id = $1 AND user_id = $2", [who.orgId, who.userId]);
  return rows[0] ?? null;
}

export async function saveProfile(client: Client, who: Self, profile: Profile): Promise<Profile> {
  const subjects = [...new Set(profile.subjects)];
  await client.query(
    `INSERT INTO study_profiles (org_id, user_id, grade, subjects) VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id, user_id) DO UPDATE SET grade = excluded.grade, subjects = excluded.subjects, updated_at = now()`,
    [who.orgId, who.userId, profile.grade, subjects],
  );
  return { grade: profile.grade, subjects };
}
