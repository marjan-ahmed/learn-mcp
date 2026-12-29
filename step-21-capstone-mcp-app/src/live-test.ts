// Tests the assistant writes itself, there and then. Slate plans each one from the
// board's pattern, hands over the book passages, and checks what comes back.
// Pure functions: the tools (mock-paper.ts, show-test.ts) read the database.

export type Kind = "mcq" | "crq" | "erq";
export type Idea = { title: string; trap: string; years: number[] };
export type Slo = { code: string; text: string; command_word: string; level: string; ideas: Idea[] };
export type Slot = { type: Kind; marks: number; slo: string; idea: Idea | null };

// After one SLO, two questions are enough. The short test belongs to a finished topic.
export const SHORT_SLO = [{ type: "mcq", marks: 1, count: 2 }] as const;
export const SHORT_TOPIC = [{ type: "mcq", marks: 1, count: 5 }, { type: "crq", marks: 3, count: 2 }] as const;

// The formula, in our own words. SPECIMEN-FORMULA.md shows where it comes from.
// It quotes none of the board's questions, and must not start to.
export const FORMULA = [
  "Each question is one SLO, one idea, a new setting, and wrong answers a student would really reach.",
  "MCQ: one or two short lines, often a sentence the option finishes. Change the setting each time: another reaction, another number, a lab bench, a factory, a kitchen. Put any twist in one word, in capitals: NOT, EXCEPT, MAINLY, MOST, BEST.",
  "Build each wrong option from a real slip: the opposite direction, the right idea with one wrong step, a close neighbour, a value off by a little, a statement that is half true, or two topics mixed up. Keep the four options alike in length and kind.",
  "CRQ: open with a real scene or one equation. Then either a ladder (1 mark to name it, the rest for why), or a table or list to complete. ERQ: parts of 2 marks, such as equations then their type, a process step by step, or harm then what to do about it.",
  "One mark buys one separate point. A balanced equation, its conditions and its state symbols can each carry a mark.",
];

// What one test asks for. The ideas that came in more than half of the past papers go
// in first, the most repeated of them before the rest, as many as there is room for.
// Chance fills what is left, leaning to what was asked more often, and there no SLO is
// used twice while another is left. `papers` is how many past papers were counted.
export function plan(shape: readonly { type: Kind; marks: number; count: number }[], slos: Slo[], papers: number, random: () => number = Math.random): Slot[] {
  if (slos.length === 0) return [];
  const uses = new Map(slos.map((s) => [s.code, 0]));
  const seen = new Set<string>();
  // A written question needs more than a definition to fill its marks.
  const suits = (s: Slo, type: Kind) => type === "mcq" || s.level !== "remember";
  const weight = (s: Slo, type: Kind) => (1 + Math.max(0, ...s.ideas.map((i) => i.years.length))) * (suits(s, type) ? 1 : 0.25);

  // The written ones choose first, because fewer SLOs suit them.
  const open = [...shape].sort((a, b) => b.marks - a.marks).flatMap(({ type, marks, count }) => Array.from({ length: count }, () => ({ type, marks })));
  const ideas = [...new Map(slos.flatMap((s) => s.ideas).map((i) => [i.title, i])).values()];
  const usual = ideas
    .filter((i) => i.years.length * 2 > papers)
    .map((idea) => ({ idea, tie: random() }))
    .sort((a, b) => b.idea.years.length - a.idea.years.length || a.tie - b.tie)
    .slice(0, open.length)
    .map(({ idea }) => idea);

  const slots = open.map(({ type, marks }, n): Slot => {
    const about = (idea: Idea) => slos.filter((s) => s.ideas.some((i) => i.title === idea.title));
    let next = usual.findIndex((i) => about(i).some((s) => suits(s, type)));
    // No room to wait for a better fit.
    if (next < 0 && usual.length >= open.length - n) next = 0;
    const first = next < 0 ? undefined : usual.splice(next, 1)[0];

    const fits = first ? about(first) : slos;
    const best = first && fits.some((s) => suits(s, type)) ? fits.filter((s) => suits(s, type)) : fits;
    const least = Math.min(...best.map((s) => uses.get(s.code)!));
    const free = best.filter((s) => uses.get(s.code) === least);
    let at = random() * free.reduce((sum, s) => sum + weight(s, type), 0);
    const slo = free.find((s) => (at -= weight(s, type)) < 0) ?? free.at(-1)!;
    uses.set(slo.code, least + 1);

    const own = [...slo.ideas].sort((a, b) => b.years.length - a.years.length);
    const idea = first ?? own.find((i) => !seen.has(i.title)) ?? own[0] ?? null;
    if (idea) seen.add(idea.title);
    return { type, marks, slo: slo.code, idea };
  });
  const order = { mcq: 0, crq: 1, erq: 2 };
  return slots.sort((a, b) => order[a.type] - order[b.type]);
}

// How many past papers asked the idea a question was written for, or null. The
// assistant names the idea, and the count comes from the database, so it can't make
// one up or claim an idea that isn't the SLO's.
export function askedBefore(named: string | undefined, ideas: { title: string; years: number }[], papers: number): { years: number; papers: number } | null {
  const idea = named === undefined ? undefined : ideas.find((i) => bare(i.title) === bare(named));
  return idea && idea.years > 0 ? { years: idea.years, papers } : null;
}

export type Written = {
  slo: string;
  idea?: string | undefined;
  type: Kind;
  marks: number;
  stem: string;
  quote: string;
  options?: { text: string; why_wrong?: string | undefined }[] | undefined;
  working?: string | undefined;
  correct?: "A" | "B" | "C" | "D" | undefined;
  parts?: { text: string; marks: number }[] | undefined;
  points?: string[] | undefined;
};

// Letters and digits only, so a line break, a dash, a subscript or the books' LaTeX
// ($N_{2(g)}$ for N₂(g)) can't hide a match.
export const bare = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/\\[a-z]+/gi, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

const LETTERS = ["A", "B", "C", "D"] as const;

const wordsOf = (text: string) => text.split(/\s+/).map(bare).filter(Boolean);

// The words of the book a question rests on, or null. An exact copy is used as it
// is. A near copy (most of its three-word runs are on one line of the book) is
// replaced by that line, so what the student reads is always the book's own.
export function fromBook(quote: string, passages: string[]): string | null {
  const said = bare(quote);
  if (said.length < 12) return null;
  if (passages.some((p) => bare(p).includes(said))) return quote;
  const words = wordsOf(quote);
  const runs = words.slice(2).map((_, i) => words.slice(i, i + 3).join(""));
  let best = { share: 0, line: "" };
  for (const line of passages.flatMap((p) => p.split(/(?<=[.?!])\s+|\n{2,}/))) {
    const text = bare(line);
    const share = runs.filter((r) => text.includes(r)).length / (runs.length || 1);
    if (share > best.share) best = { share, line };
  }
  return best.share >= 0.6 ? best.line.replace(/\s+/g, " ").trim().slice(0, 400) : null;
}

// What is wrong with one question that Slate can't put right itself, or null.
// This can't tell that a key is right: it can tell that the question is whole, is
// on an SLO Slate covers, and rests on words that really are in the book.
function fault(q: Written, book: string[] | undefined): string | null {
  if (!book) return `Slate has no passages open for SLO ${q.slo}. Use an SLO from the plan.`;
  if (!fromBook(q.quote, book)) return `the quote is not in the passages of SLO ${q.slo}. Copy a few words in a row from one passage.`;
  if (/https?:|www\./i.test(JSON.stringify(q))) return "take the web address out.";
  if (q.type === "mcq") {
    if (q.options?.length !== 4 || !q.correct) return "an MCQ needs four options and the letter of the right one.";
    // Compared as written: 1 × 10⁻³ and 1 × 10³ differ only in a sign.
    if (new Set(q.options.map((o) => o.text.replace(/\s+/g, " ").toLowerCase())).size < 4) return "two options are the same.";
    if (q.options.some((o) => /\b(all|none|both) of (the )?(above|these)\b/i.test(o.text))) return "give each option its own answer, not 'all' or 'none of these'.";
    if (!q.working) return "solve it in working before you give the letter.";
    return null;
  }
  if (q.options?.length || q.correct) return "a written question has no options.";
  if (!q.points || q.points.length < 2) return "a written question needs its mark points, one for each mark.";
  if (q.parts?.length && q.parts.reduce((n, p) => n + p.marks, 0) !== q.points.length) return "the marks of its parts and its mark points don't match.";
  return null;
}

// Moves right answers off a letter that has too many, by swapping two options.
// A question whose own words name a letter keeps its order.
function spread(questions: Written[]): Written[] {
  const out = [...questions];
  const mcqs = out.flatMap((q, i) => (q.type === "mcq" ? [i] : []));
  if (mcqs.length < 3) return out;
  const count = (l: string) => mcqs.filter((i) => out[i]!.correct === l).length;
  for (const i of mcqs) {
    const q = out[i]!;
    const least = [...LETTERS].sort((a, b) => count(a) - count(b))[0]!;
    if (count(q.correct!) <= Math.ceil(mcqs.length / 4) || /\b(option|answer|letter) [A-D]\b|\([A-D]\)/.test(JSON.stringify([q.stem, q.working, q.options]))) continue;
    const options = [...q.options!];
    const [from, to] = [LETTERS.indexOf(q.correct!), LETTERS.indexOf(least)];
    [options[from], options[to]] = [options[to]!, options[from]!];
    out[i] = { ...q, options, correct: least };
  }
  return out;
}

// Makes a test ready to show. Sending one back means the student waits while all of
// it is written again, so Slate puts right what it can (the order of the options, a
// mark that doesn't match its points, "a)" typed twice, a slip in a quote) and
// leaves out a question it can't. `left` says why, for the assistant.
export function ready(questions: Written[], passages: Map<string, string[]>): { questions: Written[]; left: string[] } {
  const left: string[] = [];
  const kept: Written[] = [];
  const stems = new Set<string>();
  for (const [i, q] of questions.entries()) {
    const book = passages.get(q.slo);
    const wrong = stems.has(bare(q.stem)) ? "it is the same as an earlier question." : fault(q, book);
    if (wrong) {
      left.push(`Question ${i + 1}: ${wrong}`);
      continue;
    }
    stems.add(bare(q.stem));
    kept.push({
      ...q,
      quote: fromBook(q.quote, book!)!,
      marks: q.type === "mcq" ? 1 : q.points!.length,
      parts: q.parts?.map((p) => ({ ...p, text: p.text.replace(/^\(?(?:[a-h]|i{1,3}|iv|v|vi)\)\s*|^[a-h]\.\s+/i, "") })),
    });
  }
  return { questions: spread(kept), left };
}
