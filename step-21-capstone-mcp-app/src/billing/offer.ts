import type { Client } from "pg";
import type { Self } from "../db/tenant";
import { planRow, rupees } from "./plans";

// What a student is told when a Free limit stops them. The rules, from Marjan:
//   no price before one explanation and one finished short test;
//   then, in this order: what they just did, what the pass opens next, the price;
//   once a day at most, and never in the middle of a test or its marking.
// The server decides whether a price may be named, and names it once a day, whichever
// assistant is used. It can't see that a test is open in the chat, so offerText asks
// the assistant to check that before anything else.

export const PASS_TERMS = "It is a 30-day pass that does not renew by itself, no money is taken again unless they pay again, and there are no refunds";

export type Study = { explained: number; explained_today: number; tested: number; tested_today: number };
export type Limit = { kind: "day"; calls: number } | { kind: "chapter"; wanted: string };

const many = (n: number, thing: string) => `${n} ${thing}${n === 1 ? "" : "s"}`;

// The two refusals. `offer` is what offerFor returns, or nothing on a paid plan.
export const dayText = (plan: { name: string; calls_per_day: number }, hours: number, offer: string) =>
  `Nothing was done: this student has used all ${plan.calls_per_day} calls the ${plan.name} plan includes today. They start again at midnight in Pakistan, in about ${many(hours, "hour")}. ${offer ? `${offer} ` : ""}get_my_plan still works. Don't answer from memory instead.`;
export const chapterText = (wanted: string, open: string, offer: string) =>
  `Nothing was done: ${wanted} is not in the Free plan. Free includes: ${open}. ${offer} Don't teach the locked chapter from memory.`;

// Pure, so each sentence can be tested and given to the evals.
export function offerText(study: Study, limit: Limit, monthly: { price_paisa: number; days: number | null; calls_per_day: number }): string {
  const today = [study.explained_today && `read ${many(study.explained_today, "explanation")}`, study.tested_today && `finished a short test on ${many(study.tested_today, "syllabus point")}`].filter(Boolean).join(" and ");
  const did = today ? `Today they ${today}.` : `So far they have finished a short test on ${many(study.tested, "syllabus point")}.`;
  const next = limit.kind === "chapter" ? `${limit.wanted}, with every other chapter Slate has loaded` : `every chapter Slate has loaded, and ${monthly.calls_per_day} calls a day in place of ${limit.calls}, starting now`;
  return (
    `First check the chat. If a test is open, or handed in and its marks are not shown yet, say nothing about the pass or its price in this message: only that the test or its marks come first. ` +
    `Otherwise tell the student these three things, once, in this order, in two or three plain sentences. ` +
    `1. What they did: ${did} ` +
    `2. What the pass opens next: ${next}. ` +
    `3. The price: ${rupees(monthly.price_paisa)} for ${monthly.days} days. ${PASS_TERMS}. ` +
    `Then leave it: don't persuade, hurry them or bring it up again. Call upgrade_plan only if they ask for the pass.`
  );
}

export const NO_OFFER = "Don't mention paying or a price. If they ask about plans themselves, call get_my_plan.";
export const ALREADY_TOLD = `They have already been told about the pass today. ${NO_OFFER}`;

export async function offerFor(c: Client, who: Self, limit: Limit): Promise<string> {
  const study = (await c.query<Study>("SELECT explained, explained_today, tested, tested_today FROM my_study_so_far()")).rows[0]!;
  if (study.explained === 0 || study.tested === 0) return NO_OFFER;
  // The first refusal of the day takes the one mention. usage_counters is cleared
  // of old days by the rate limit, so this leaves nothing behind.
  const { rowCount } = await c.query(
    `INSERT INTO usage_counters (org_id, user_id, kind, window_start)
     VALUES ($1, $2, 'offer', date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi') ON CONFLICT DO NOTHING`,
    [who.orgId, who.userId],
  );
  return rowCount === 1 ? offerText(study, limit, await planRow(c, "monthly")) : ALREADY_TOLD;
}
