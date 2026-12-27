import type { Client } from "pg";
import { forTenant } from "./db/tenant";
import { CLASSES, readProfile, type Profile } from "./profile";
import { getTenant } from "./tenant";
import { safeDbErrorFields, toolError, type ToolError } from "./tools/errors";

// A student sees their own class and subjects only, run by the wrapper in
// src/server.ts before every study tool. It is on the server, so it holds
// whatever model or screen calls. The student can change both at any time with
// set_my_profile: this keeps study material relevant, it is not a paid limit.
// Someone who has saved no profile yet (the connect page asks for one) is not
// held to anything.

const STUDY_TOOLS = new Set([
  "list_slos",
  "explain_slo",
  "search_books",
  "practice_question",
  "check_answer",
  "mock_paper",
  "mark_paper",
  "revision_plan",
  "my_progress",
  "today",
]);

export const partName = (grade: number) => CLASSES.find((c) => c.grade === grade)?.name ?? `Class ${grade}`;
export const levelOf = (grade: number) => (grade <= 10 ? "ssc" : "hssc");

export type Lock = { refused: ToolError | null; args: unknown };

const refusal = (profile: Profile, asked: string) =>
  ({
    ...toolError(
      `Nothing was done: this student's profile says ${partName(profile.grade)}, studying ${profile.subjects.join(", ")}, and ${asked}. ` +
        "Slate shows only their own part and subjects. Say so, and don't teach it from memory. " +
        "If the student asks to change their part or subjects, call set_my_profile.",
    ),
    _meta: { "slate/refusal": "outside_profile" },
  }) as ToolError;

// Which parts and subjects hold what the call names.
async function holders(c: Client, args: Record<string, unknown>): Promise<{ grade: number; subject: string }[]> {
  const ids = [args.question_id, ...(Array.isArray(args.question_ids) ? args.question_ids : [])].filter((n): n is number => typeof n === "number");
  const slo = typeof args.slo === "string" ? args.slo : null;
  const topic = typeof args.topic === "string" ? args.topic : null;
  const subject = typeof args.subject === "string" ? args.subject : null;
  if (ids.length === 0 && !(subject && (slo || topic))) return [];
  const { rows } = await c.query<{ grade: number; subject: string }>(
    `SELECT DISTINCT t.grade, su.slug AS subject
       FROM slos o JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id)
       LEFT JOIN questions q ON q.slo_id = o.slo_id
      WHERE CASE WHEN cardinality($1::int[]) > 0 THEN q.question_id = ANY ($1::int[])
                 ELSE su.slug = $2 AND ($3::text IS NULL OR o.code = $3) AND ($4::text IS NULL OR t.number::text = $4) END`,
    [ids, subject, slo, topic],
  );
  return rows;
}

export async function classLock(tool: string, input: unknown): Promise<Lock> {
  const args = (input ?? {}) as Record<string, unknown>;
  if (!STUDY_TOOLS.has(tool)) return { refused: null, args: input };
  const tenant = getTenant();
  try {
    return await forTenant(tenant, async (c): Promise<Lock> => {
      const profile = await readProfile(c, tenant);
      if (!profile) return { refused: null, args: input };
      const no = (asked: string): Lock => ({ refused: refusal(profile, asked), args: input });
      const mine = (x: { grade: number; subject: string }) => x.grade === profile.grade && profile.subjects.includes(x.subject);

      if (typeof args.subject === "string" && !profile.subjects.includes(args.subject)) return no(`${args.subject} is not one of their subjects`);
      if (typeof args.grade === "number" && args.grade !== profile.grade) return no(`that is ${partName(args.grade)}`);
      if (typeof args.level === "string" && args.level !== levelOf(profile.grade)) return no(`that is ${args.level.toUpperCase()}`);

      const found = await holders(c, args);
      const byId = args.question_id !== undefined || args.question_ids !== undefined;
      const outside = byId ? found.find((x) => !mine(x)) : found.some(mine) ? undefined : found[0];
      if (outside) return no(`that is ${outside.subject}, ${partName(outside.grade)}`);

      // Left out, the tool looks only in their own part, and their subject if they study one.
      const own: Record<string, unknown> = { ...args, grade: profile.grade };
      if (tool === "my_progress" && !own.subject && profile.subjects.length === 1) own.subject = profile.subjects[0];
      return { refused: null, args: byId ? input : own };
    });
  } catch (err) {
    // The profile can't be read, so don't guess: refuse.
    console.error(JSON.stringify({ event: "class_lock_error", tool, ...safeDbErrorFields(err) }));
    return { refused: toolError(`Nothing was done: ${tool} couldn't start just now. Try it again in a moment.`), args: input };
  }
}
