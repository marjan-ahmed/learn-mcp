import type { Client } from "pg";
import { forTenant } from "./db/tenant";
import { CLASSES, readProfile, type Profile } from "./profile";
import { askedTopics } from "./progress";
import { getTenant } from "./tenant";
import { safeDbErrorFields, toolError, type ToolError } from "./tools/errors";

// A student sees their own class and subjects only, run by the wrapper in
// src/server.ts before every study tool. It is on the server, so it holds
// whatever model or screen calls. The student can change both at any time with
// set_my_profile: this keeps study material relevant, it is not a paid limit.
// Someone who has saved no profile yet (the connect page asks for one) is not
// held to a part or subjects. Everyone is held to the subjects Slate has a book for,
// read from the database, so a new subject opens by being loaded.

const STUDY_TOOLS = new Set([
  "find_slo",
  "list_slos",
  "explain_slo",
  "drawing_guide",
  "draw_visual",
  "draw_for_slo",
  "slo_drawing",
  "draw_slo",
  "search_books",
  "practice_question",
  "check_answer",
  "mock_paper",
  "show_test",
  "save_practice",
  "save_answers",
  "my_mistakes",
  "stored_paper",
  "mark_paper",
  "revision_plan",
  "my_progress",
  "today",
]);

// The student's own saved answers and marks. They stay theirs after a change of part or
// subject, so these open on the part they study now but give an older one when asked.
const OWN_RECORDS = new Set(["my_mistakes", "my_progress"]);

export const partName = (grade: number) => CLASSES.find((c) => c.grade === grade)?.name ?? `Class ${grade}`;
export const levelOf = (grade: number) => (grade <= 10 ? "ssc" : "hssc");

export type Lock = { refused: ToolError | null; args: unknown };

// These take a drawing or the name of one, and have no use for the class.
const DRAWING_TOOLS = new Set(["drawing_guide", "draw_visual", "draw_for_slo", "slo_drawing"]);

// These teach or draw, so they need a book. Questions, tests and marking say for
// themselves what they have.
const NEEDS_BOOK = new Set(["explain_slo", "search_books", "draw_slo", ...DRAWING_TOOLS]);

// The subjects with at least one approved passage, in one part or in any.
async function withBooks(c: Client, grade: number | null): Promise<string[]> {
  const { rows } = await c.query<{ slug: string }>(
    `SELECT DISTINCT su.slug
       FROM slos o JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id)
      WHERE ($1::int IS NULL OR t.grade = $1)
        AND (EXISTS (SELECT 1 FROM slo_packets k WHERE k.slo_id = o.slo_id AND jsonb_array_length(coalesce(k.body -> 'passages', '[]')) > 0)
          OR EXISTS (SELECT 1 FROM slo_sources m JOIN slo_source_passages x USING (slo_id, source_id)
                      WHERE m.slo_id = o.slo_id AND m.status = 'approved' AND x.coverage <> 'none'))
      ORDER BY su.slug`,
    [grade],
  );
  return rows.map((r) => r.slug);
}

// One idea can be in two subjects: enzymes that digest food are in Chemistry too, and
// what is in the student's own syllabus is never refused. So the assistant looks
// through that syllabus before it says no.
const lookFirst = (open: string[]) =>
  open.length
    ? `Before you refuse, look for the idea in the SLO list of ${open.join(" and ")} with find_slo. If an SLO there covers it, never refuse: call explain_slo for that SLO and teach it as that subject. If none does, `
    : "";
const NOTHING_ELSE = "Don't explain it, draw it or teach it from memory. ";

// open: the student's own subjects that have a book.
export const refusal = (profile: Profile, asked: string, open: string[]) =>
  ({
    ...toolError(
      `Nothing was done: this student's profile says ${partName(profile.grade)}, studying ${profile.subjects.join(", ")}, and ${asked}. ` +
        `Slate teaches only their own part and subjects. ${lookFirst(open)}${open.length ? "say" : "Say"} it isn't in the part and subjects they chose. ${NOTHING_ELSE}` +
        "Offer to change their part or subjects, and call set_my_profile only if they say yes.",
    ),
    _meta: { "slate/refusal": "outside_profile" },
  }) as ToolError;

// Choosing the subject wouldn't help, so this doesn't offer to add it.
export const noBook = (subject: string, open: string[]) =>
  ({
    ...toolError(
      `Nothing was done: Slate doesn't have the ${subject} book yet${open.length ? `. It has ${open.join(" and ")}` : ""}. ` +
        `${lookFirst(open)}${open.length ? "say" : "Say"} Slate doesn't have the ${subject} book yet. ${NOTHING_ELSE}`,
    ),
    _meta: { "slate/refusal": "no_book" },
  }) as ToolError;

// Which parts and subjects hold what the call names.
async function holders(c: Client, args: Record<string, unknown>): Promise<{ grade: number; subject: string }[]> {
  const ids = [args.question_id, ...(Array.isArray(args.question_ids) ? args.question_ids : [])].filter((n): n is number => typeof n === "number");
  const slo = typeof args.slo === "string" ? args.slo : null;
  const topics = askedTopics(args);
  const subject = typeof args.subject === "string" ? args.subject : null;
  if (ids.length === 0 && !(subject && (slo || topics))) return [];
  const { rows } = await c.query<{ grade: number; subject: string }>(
    `SELECT DISTINCT t.grade, su.slug AS subject
       FROM slos o JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id)
       LEFT JOIN questions q ON q.slo_id = o.slo_id
      WHERE CASE WHEN cardinality($1::int[]) > 0 THEN q.question_id = ANY ($1::int[])
                 ELSE su.slug = $2 AND ($3::text IS NULL OR o.code = $3) AND ($4::text[] IS NULL OR t.number::text = ANY ($4)) END`,
    [ids, subject, slo, topics],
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
      const asks = NEEDS_BOOK.has(tool) && typeof args.subject === "string" ? args.subject : null;
      if (!profile) {
        const books = asks ? await withBooks(c, null) : [];
        return { refused: asks && !books.includes(asks) ? noBook(asks, books) : null, args: input };
      }
      if (OWN_RECORDS.has(tool)) {
        // Named nothing: the part they study now, and their subject if they study one.
        const only = tool === "my_progress" && !args.subject && args.grade === undefined && profile.subjects.length === 1 ? { subject: profile.subjects[0] } : {};
        return { refused: null, args: { ...args, grade: args.grade ?? profile.grade, ...only } };
      }
      const books = await withBooks(c, profile.grade);
      const open = profile.subjects.filter((s) => books.includes(s));
      const no = (asked: string): Lock => ({ refused: refusal(profile, asked, open), args: input });
      const mine = (x: { grade: number; subject: string }) => x.grade === profile.grade && profile.subjects.includes(x.subject);

      // Not chosen, and no part of Slate has its book: adding it would change nothing.
      if (asks && !profile.subjects.includes(asks) && !(await withBooks(c, null)).includes(asks)) return { refused: noBook(asks, open), args: input };
      if (typeof args.subject === "string" && !profile.subjects.includes(args.subject)) return no(`${args.subject} is not one of their subjects`);
      const found = await holders(c, args);
      // An assistant reads "SLO 11.4.1" or "topic 11" as Class 11, so HSSC. When what
      // it names is in the student's own part, the level was the slip: drop it.
      const levelSlip = typeof args.level === "string" && args.level !== levelOf(profile.grade) && found.some(mine);
      if (typeof args.level === "string" && args.level !== levelOf(profile.grade) && !levelSlip) return no(`that is ${args.level.toUpperCase()}`);
      // An assistant reads "topic 9" as Class 9. When the topic or SLO is in the
      // student's own part and not in the one it named, the number was the slip.
      // show_test names its SLOs inside the questions, and looks only in their part.
      const slip = tool === "show_test" || (found.some(mine) && !found.some((x) => x.grade === args.grade));
      if (typeof args.grade === "number" && args.grade !== profile.grade && !slip) return no(`that is ${partName(args.grade)}`);
      const byId = args.question_id !== undefined || args.question_ids !== undefined;
      const outside = byId ? found.find((x) => !mine(x)) : found.some(mine) ? undefined : found[0];
      if (outside) return no(`that is ${outside.subject}, ${partName(outside.grade)}`);

      if (asks && !open.includes(asks)) return { refused: noBook(`${partName(profile.grade)} ${asks}`, open), args: input };

      // Left out, the tool looks only in their own part.
      const own = levelSlip ? { ...args, level: undefined } : args;
      return { refused: null, args: byId || DRAWING_TOOLS.has(tool) ? own : { ...own, grade: profile.grade } };
    });
  } catch (err) {
    // The profile can't be read, so don't guess: refuse.
    console.error(JSON.stringify({ event: "class_lock_error", tool, ...safeDbErrorFields(err) }));
    return { refused: toolError(`Nothing was done: ${tool} couldn't start just now. Try it again in a moment.`), args: input };
  }
}
