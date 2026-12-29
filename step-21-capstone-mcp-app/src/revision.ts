// A week-by-week revision plan: what is weakest and worth most comes first, and
// each week holds about the same amount of teaching time.

import { WEAK_TWICE } from "./practice";

export type RevisionInput = {
  slo: string;
  text: string;
  command_word: string;
  attempts: number;
  percent: number | null;
  // Marks the board paper gives the SLO's topic, shared among its SLOs.
  weight: number;
  // Class periods the pacing guide gives the SLO's subtopic, shared among its
  // SLOs. Null when no guide is loaded for it.
  periods: number | null;
  // Weak results in short tests since the last good one. Practice, not marks.
  weak_results?: number | undefined;
};
export type RevisionStep = { slo: string; text: string; command_word: string; why: string };
export type RevisionWeek = { week: number; starts: string; periods: number | null; slos: RevisionStep[] };

const DAY = 86_400_000;

export function daysUntil(examDate: string, now: Date): number {
  return Math.ceil((Date.parse(`${examDate}T00:00:00Z`) - now.getTime()) / DAY);
}

// The SLOs to look at next: those never practised first, then the lowest marks.
// Among equals, the one worth more in the paper; otherwise the syllabus order.
export function weakest<T extends { attempts: number; percent: number | null; weight: number }>(slos: T[], n: number): T[] {
  return [...slos].sort((a, b) => Number(a.attempts > 0) - Number(b.attempts > 0) || (a.percent ?? 0) - (b.percent ?? 0) || b.weight - a.weight).slice(0, n);
}

// Without a complete pacing guide every SLO counts the same, so a plan never
// mixes real periods with guesses.
export function revisionPlan(slos: RevisionInput[], weeks: number, now: Date): RevisionWeek[] {
  // Never tried counts as weak as 0%. Anything at 80% or more goes to the end.
  const need = (s: RevisionInput) => s.weight * (100 - (s.percent ?? 0));
  // Weak twice in short tests comes before everything: it was tried, and it didn't stick.
  const twice = (s: RevisionInput) => Number((s.weak_results ?? 0) >= WEAK_TWICE);
  const ordered = [...slos].sort((a, b) => twice(b) - twice(a) || Number((a.percent ?? 0) >= 80) - Number((b.percent ?? 0) >= 80) || need(b) - need(a));
  const paced = slos.every((s) => s.periods !== null);
  const size = (s: RevisionInput) => (paced ? s.periods! : 1);
  const perWeek = ordered.reduce((n, s) => n + size(s), 0) / weeks;

  const plan: (RevisionWeek & { total: number })[] = [];
  let before = 0;
  for (const s of ordered) {
    // The week its middle falls in, so a long SLO isn't split or pushed late.
    // Never skips a week: spare weeks are left at the end, before the exam.
    const middle = Math.min(weeks, Math.floor((before + size(s) / 2) / perWeek) + 1);
    before += size(s);
    let into = plan.at(-1);
    const week = Math.min(middle, (into?.week ?? 0) + 1);
    if (into?.week !== week) {
      into = { week, starts: new Date(now.getTime() + (week - 1) * 7 * DAY).toISOString().slice(0, 10), periods: null, slos: [], total: 0 };
      plan.push(into);
    }
    into.total += size(s);
    into.slos.push({ slo: s.slo, text: s.text, command_word: s.command_word, why: `${s.attempts === 0 ? (s.weak_results === undefined ? "not practised yet" : "no marks yet") : `${s.percent}% so far`}${twice(s) ? `, weak in ${s.weak_results} short tests` : ""}` });
  }
  return plan.map(({ total, ...w }) => ({ ...w, periods: paced ? Math.round(total * 10) / 10 : null }));
}
