// What makes an eval answer pass. Pure, so the unit tests can prove that a bad
// answer fails.

export type Cited = { book: string; from: number; to: number };
export type Point = { text: string; book: string | null; pages: string | null };

// "49", "49-50" or "p. 49" to a range. Null when there is no page in it.
export function pageRange(pages: string | null | undefined): { from: number; to: number } | null {
  const found = String(pages ?? "").match(/(\d+)(?:\s*[-–]\s*(\d+))?/);
  if (!found) return null;
  const from = Number(found[1]);
  return { from, to: Number(found[2] ?? from) };
}

const inside = (c: Cited, wide: Cited[]) => wide.some((w) => w.book === c.book && w.from <= c.from && c.to <= w.to && c.from <= c.to);
const overlaps = (a: Cited, b: Cited) => a.book === b.book && a.from <= b.to && b.from <= a.to;

// Every problem with an answer; an empty list is a pass.
export function problems(points: Point[], packet: Cited[], expected: Cited[]): string[] {
  if (points.length === 0) return ["no points, so no citation"];
  const out: string[] = [];
  const cited: Cited[] = [];
  for (const [i, p] of points.entries()) {
    const range = pageRange(p.pages);
    if (!p.book || !range) {
      out.push(`point ${i + 1} has no citation`);
      continue;
    }
    const c = { book: p.book, ...range };
    if (inside(c, packet)) cited.push(c);
    else out.push(`point ${i + 1} cites ${c.book} ${c.from}-${c.to}, which is not in the packet`);
  }
  if (!cited.some((c) => expected.some((e) => overlaps(c, e)))) out.push(`no point cites a page that answers the question (cited: ${cited.map((c) => `${c.book} ${c.from}-${c.to}`).join(", ") || "none"})`);
  return out;
}

export type EvalSet = {
  subject: string;
  level: string;
  grade: number;
  questions: { slo: string; question: string; cite: Cited[] }[];
  unanswerable: string[];
};

// The set itself: two questions for every SLO that has a packet, each expecting
// only pages the packet holds.
export function setProblems(set: EvalSet, packets: Record<string, Cited[]>): string[] {
  const out: string[] = [];
  for (const slo of Object.keys(packets)) {
    const n = set.questions.filter((q) => q.slo === slo).length;
    if (n < 2) out.push(`SLO ${slo} has ${n} question(s), not 2`);
  }
  for (const q of set.questions) {
    const packet = packets[q.slo];
    if (!packet) out.push(`SLO ${q.slo} has no packet: ${q.question}`);
    else if (q.cite.length === 0) out.push(`no expected page: ${q.question}`);
    else for (const c of q.cite) if (!inside(c, packet)) out.push(`${q.slo} expects ${c.book} ${c.from}-${c.to}, which is not in the packet: ${q.question}`);
  }
  return out;
}

// The marking eval: how far Slate's marks are from a person's, on average.
export const MARKING_GAP = 0.5;
export function markingGap(marked: { person: number; slate: number }[]): { average: number; passed: boolean } {
  if (marked.length === 0) return { average: Infinity, passed: false };
  const average = marked.reduce((n, m) => n + Math.abs(m.person - m.slate), 0) / marked.length;
  return { average, passed: average <= MARKING_GAP };
}
