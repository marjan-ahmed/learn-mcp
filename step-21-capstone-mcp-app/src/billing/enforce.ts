import type { Client } from "pg";
import { forTenant } from "../db/tenant";
import { askedTopics } from "../progress";
import { getTenant } from "../tenant";
import { safeDbErrorFields, toolError, type ToolError } from "../tools/errors";
import { chapterText, dayText, offerFor } from "./offer";
import { currentPlan } from "./plans";

// The plan check, run by the wrapper in src/server.ts before every tool. It reads
// the plan from Neon on each call, so a payment or a refund counts from the next
// one. It is on the server, so it holds whatever client, screen or model calls.
//
// Two limits:
//   calls a day, starting again at midnight in Pakistan;
//   chapters: Free opens each subject's first one. The database hides the rest
//   (0010_billing.sql); this file says why, so the student isn't told that
//   Slate doesn't have them.

// The way out of a limit, and the right to delete, must never be blocked by it.
// A drawing isn't counted either: it goes with an explanation that was, it holds
// no book content, and a drawing with a mistake is sent again. The rate limit
// (src/tools/rate-limit.ts) still applies to it. draw_slo is the card of an
// explain_slo call that was counted, has its own limit a day, and sees only the
// chapters the database opens. show_test is the second half of a
// mock_paper call that was counted, and it checks the chapter itself.
// save_practice is the test card saving a finished short test, so a student at
// the limit never loses one.
export const EXEMPT_TOOLS = new Set(["get_my_plan", "upgrade_plan", "redeem_seat_code", "delete_my_data", "drawing_guide", "draw_visual", "draw_for_slo", "slo_drawing", "draw_slo", "show_test", "save_practice", "save_answers", "reveal_answers"]);
// Tools that teach or test a chapter's content.
const CONTENT_TOOLS = new Set(["explain_slo", "practice_question", "mock_paper", "stored_paper", "search_books"]);

// Marking is counted, but the daily limit never refuses it: a student who has
// written an answer or a paper always gets its marks.
const MARKING_TOOLS = new Set(["check_answer", "mark_paper"]);

const DAY = "date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi'";

export async function usedToday(c: Client, who: { orgId: string; userId: string }): Promise<{ used: number; resetsAt: string }> {
  const { rows } = await c.query<{ used: number; resets: Date }>(
    `SELECT coalesce((SELECT calls FROM usage_counters WHERE org_id = $1 AND user_id = $2 AND kind = 'day' AND window_start = ${DAY}), 0) AS used,
            ${DAY} + interval '1 day' AS resets`,
    [who.orgId, who.userId],
  );
  return { used: rows[0]!.used, resetsAt: new Date(rows[0]!.resets).toISOString() };
}

// Counts one call, or returns false and counts nothing at the limit. One
// statement, so twenty calls at once can't go past it.
async function spendCall(c: Client, who: { orgId: string; userId: string }, limit: number): Promise<boolean> {
  const { rowCount } = await c.query(
    `INSERT INTO usage_counters (org_id, user_id, kind, window_start) VALUES ($1, $2, 'day', ${DAY})
     ON CONFLICT (org_id, user_id, kind, window_start) DO UPDATE SET calls = usage_counters.calls + 1 WHERE usage_counters.calls < $3`,
    [who.orgId, who.userId, limit],
  );
  return rowCount === 1;
}

type Chapter = { number: number; title: string; free: boolean; wanted: boolean };

// The subject's chapters that have content, and which ones this call is about.
async function chapters(c: Client, args: Record<string, unknown>): Promise<Chapter[]> {
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  const { rows } = await c.query<Chapter>(
    `SELECT t.number, t.title, t.free,
            ($4::text[] IS NOT NULL OR $5::text IS NOT NULL) AND ($4::text[] IS NULL OR t.number::text = ANY ($4)) AND ($5::text IS NULL OR bool_or(o.code = $5)) AS wanted
       FROM topics t JOIN subjects su USING (subject_id) JOIN subtopics USING (topic_id) JOIN slos o USING (subtopic_id)
      WHERE su.slug = $1 AND ($2::text IS NULL OR su.level_code = $2) AND ($3::int IS NULL OR t.grade = $3)
      GROUP BY t.topic_id ORDER BY t.grade, t.number`,
    [text(args.subject), text(args.level), typeof args.grade === "number" ? args.grade : null, askedTopics(args), text(args.slo)],
  );
  return rows;
}

const refusal = (code: string, text: string) => ({ ...toolError(text), _meta: { "slate/refusal": code } }) as ToolError;
const names = (list: Chapter[]) => list.map((t) => `Topic ${t.number} (${t.title})`).join(", ");

// refused: send this back and don't run the tool. note: add this to its answer.
export type Gate = { refused: ToolError | null; note: string | null };
const PASS: Gate = { refused: null, note: null };

export async function planCheck(tool: string, args: unknown): Promise<Gate> {
  if (EXEMPT_TOOLS.has(tool)) return PASS;
  const tenant = getTenant();
  try {
    return await forTenant(tenant, async (c): Promise<Gate> => {
      const plan = await currentPlan(c, tenant.orgId);
      let note: string | null = null;
      if (!plan.all_chapters && CONTENT_TOOLS.has(tool)) {
        const all = await chapters(c, (args ?? {}) as Record<string, unknown>);
        const locked = all.filter((t) => !t.free);
        const wanted = all.filter((t) => t.wanted);
        const open = names(all.filter((t) => t.free)) || "none in this subject yet";
        // Refused before counting: a locked chapter costs no call.
        if (wanted.length > 0 && wanted.every((t) => !t.free)) {
          return { refused: refusal("plan_chapter_locked", chapterText(names(wanted), open, await offerFor(c, tenant, { kind: "chapter", wanted: names(wanted) }))), note: null };
        }
        if (locked.length > 0) note = `This student is on the Free plan, so only ${open} was looked at. ${names(locked)} ${locked.length === 1 ? "is" : "are"} not in it. If the question belongs there, say so and don't teach it from memory. Don't mention paying or a price.`;
      }

      if ((await spendCall(c, tenant, plan.calls_per_day)) || MARKING_TOOLS.has(tool)) return { refused: null, note };
      const { resetsAt } = await usedToday(c, tenant);
      const hours = Math.max(1, Math.ceil((Date.parse(resetsAt) - Date.now()) / 3_600_000));
      const offer = plan.plan === "free" ? await offerFor(c, tenant, { kind: "day", calls: plan.calls_per_day }) : "";
      return { refused: refusal("plan_limit_reached", dayText(plan, hours, offer)), note: null };
    });
  } catch (err) {
    // The plan can't be read, so don't guess: refuse.
    console.error(JSON.stringify({ event: "plan_check_error", tool, ...safeDbErrorFields(err) }));
    return { refused: toolError(`Nothing was done: ${tool} couldn't start just now. Try it again in a moment.`), note: null };
  }
}
