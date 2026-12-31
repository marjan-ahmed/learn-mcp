import { askedLine, type Asked } from "./asked";

// Questions the assistant writes itself, there and then: practice questions, short
// tests and specimen exams. This is Slate's harness around the writer. Slate plans
// each question from the board's pattern (the specimen-formula skill), sets how hard
// it is, hands over the book passages, and checks what comes back before the student
// sees it. Pure functions: the tools (practice-question.ts, mock-paper.ts,
// show-test.ts) read the database.

export type Kind = "mcq" | "crq" | "erq";
// How hard a question is, as SPECIMEN-FORMULA.md sorts the board's: recall a fact,
// understand an idea, or apply it where the book doesn't.
export type Demand = "recall" | "understand" | "apply";
export const DEMANDS = ["recall", "understand", "apply"] as const;
export type Idea = { title: string; trap: string; years: number[] };
export type Slo = { code: string; text: string; command_word: string; level: string; ideas: Idea[] };
export type Slot = { type: Kind; marks: number; slo: string; idea: Idea | null; demand: Demand };

// After one SLO, two questions are enough. The short test belongs to a finished topic.
export const SHORT_SLO = [{ type: "mcq", marks: 1, count: 2 }] as const;
export const SHORT_TOPIC = [{ type: "mcq", marks: 1, count: 5 }, { type: "crq", marks: 3, count: 2 }] as const;

// One practice question, written fresh. The SLO decides how hard (see demands).
export const PRACTICE = { mcq: [{ type: "mcq", marks: 1, count: 1 }], crq: [{ type: "crq", marks: 3, count: 1 }], erq: [{ type: "erq", marks: 6, count: 1 }] } as const;

// The board's mix (SPECIMEN-FORMULA.md): of 40 MCQs about 7 to 10 are plain recall
// and 6 to 10 ask the student to apply, the rest to understand. So at most one MCQ
// in four is recall, and at least one in five applies, with one at least whenever a
// test has two. A single practice question is never recall: a student who asks to
// practise wants more than a fact read back.
export const mostRecall = (mcqs: number) => (mcqs < 2 ? 0 : Math.floor(mcqs / 4));
export const leastApply = (mcqs: number) => (mcqs < 2 ? 0 : Math.max(1, Math.ceil(mcqs / 5)));

// Gives each question its demand. Apply goes to the SLOs whose own level asks for
// using an idea, recall only to SLOs that ask for remembering. A written question
// explains or uses, never recites. Pure, apart from the tie-break.
export function demands(slots: Omit<Slot, "demand">[], slos: Slo[], random: () => number = Math.random): Slot[] {
  const level = new Map(slos.map((s) => [s.code, s.level]));
  const using = (code: string) => ["apply", "analyse", "evaluate"].includes(level.get(code) ?? "");
  const out: Slot[] = slots.map((s) => ({ ...s, demand: s.type !== "mcq" && using(s.slo) ? "apply" : "understand" }));
  const mcqs = out.flatMap((s, i) => (s.type === "mcq" ? [i] : []));
  if (mcqs.length === 1) {
    out[mcqs[0]!]!.demand = level.get(out[mcqs[0]!]!.slo) === "remember" ? "understand" : "apply";
    return out;
  }
  const order = mcqs.map((i) => ({ i, tie: random() }));
  // Apply first to the SLOs made for it, then to the rest.
  const forApply = [...order].sort((a, b) => Number(using(out[b.i]!.slo)) - Number(using(out[a.i]!.slo)) || a.tie - b.tie);
  for (const { i } of forApply.slice(0, leastApply(mcqs.length))) out[i]!.demand = "apply";
  // Recall only where the SLO asks to remember, and never more than the board does.
  const forRecall = order.filter(({ i }) => out[i]!.demand === "understand" && level.get(out[i]!.slo) === "remember");
  for (const { i } of forRecall.slice(0, mostRecall(mcqs.length))) out[i]!.demand = "recall";
  return out;
}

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

  const slots = open.map(({ type, marks }, n): Omit<Slot, "demand"> => {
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
  return demands(slots, slos, random).sort((a, b) => order[a.type] - order[b.type]);
}

// How often past papers asked the idea a question was written for, or null. The
// assistant names the idea, and the count comes from the database, so it can't make
// one up or claim an idea that isn't the SLO's. The line is the one every card uses.
export type IdeaCount = { title: string; years: number[]; paper1: number; paper2: number };
export function askedBefore(named: string | undefined, ideas: IdeaCount[], papers: number): (Asked & { line: string }) | null {
  const idea = named === undefined ? undefined : ideas.find((i) => bare(i.title) === bare(named));
  if (!idea || idea.years.length === 0) return null;
  const asked: Asked = { times: idea.paper1 + idea.paper2, years: [...idea.years].sort((a, b) => b - a), paper1: idea.paper1, paper2: idea.paper2, papers };
  return { ...asked, line: askedLine(asked).replace(/^c/, "C") };
}

export type Written = {
  slo: string;
  idea?: string | undefined;
  type: Kind;
  demand: Demand;
  marks: number;
  stem: string;
  // Left out in a practice question written in one call: Slate then picks the line.
  quote?: string | undefined;
  options?: { text: string; why_wrong?: string | undefined }[] | undefined;
  working?: string | undefined;
  correct?: "A" | "B" | "C" | "D" | undefined;
  blind?: "A" | "B" | "C" | "D" | undefined;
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

// A right option that is a line of the book, or null. An understand or apply
// question answered by copying the passage is recall in disguise, the reason
// questions felt easy. Short options ("negative", "CH₄") are in any passage, so only
// an option of four words or more is compared.
// The line of the book a question is nearest to, when the writer gave no quote: the
// one sharing most words of four letters or more with the stem, the right answer,
// the working and the mark points. The student reads it after marking, so it is
// always the book's own words.
export function nearestLine(q: Written, passages: string[]): string {
  const right = q.correct ? (q.options?.[LETTERS.indexOf(q.correct)]?.text ?? "") : "";
  const want = new Set(wordsOf([q.stem, right, q.working ?? "", ...(q.points ?? [])].join(" ")).filter((w) => w.length >= 4));
  const lines = passages.flatMap((p) => p.split(/(?<=[.?!])\s+|\n{2,}/)).filter((l) => bare(l).length >= 12);
  let best = { score: -1, line: lines[0] ?? passages[0] ?? "" };
  for (const line of lines) {
    const score = new Set(wordsOf(line).filter((w) => want.has(w))).size;
    if (score > best.score) best = { score, line };
  }
  return best.line.replace(/\s+/g, " ").trim().slice(0, 400);
}

export function copiedAnswer(q: Written, book: string[]): string | null {
  if (q.type !== "mcq" || q.demand === "recall" || !q.correct) return null;
  const right = q.options?.[LETTERS.indexOf(q.correct)]?.text ?? "";
  if (wordsOf(right).length < 4) return null;
  return book.some((p) => bare(p).includes(bare(right))) ? right : null;
}

// What is wrong with one question that Slate can't put right itself, or null.
// This can't prove that a key is right: it can tell that the question is whole, is
// on an SLO Slate covers, rests on words that really are in the book, isn't an
// understand or apply question answered by a line of the book, and that the writer
// reached the same letter twice, once from the stem and options alone.
function fault(q: Written, book: string[] | undefined): string | null {
  if (!book) return `Slate has no passages open for SLO ${q.slo}. Use an SLO from the plan.`;
  if (q.quote !== undefined && !fromBook(q.quote, book)) return `the quote is not in the passages of SLO ${q.slo}. Copy a few words in a row from one passage.`;
  if (/https?:|www\./i.test(JSON.stringify(q))) return "take the web address out.";
  if (q.type === "mcq") {
    if (q.options?.length !== 4 || !q.correct) return "an MCQ needs four options and the letter of the right one.";
    // Compared as written: 1 × 10⁻³ and 1 × 10³ differ only in a sign.
    if (new Set(q.options.map((o) => o.text.replace(/\s+/g, " ").toLowerCase())).size < 4) return "two options are the same.";
    if (q.options.some((o) => /\b(all|none|both) of (the )?(above|these)\b/i.test(o.text))) return "give each option its own answer, not 'all' or 'none of these'.";
    if (!q.working) return "solve it in working before you give the letter.";
    if (!q.blind) return "solve it a second time from the stem and options alone, without your working, and give that letter as blind.";
    if (q.blind !== q.correct) return `solved again from the stem and options it gives ${q.blind}, but the key says ${q.correct}. One of them is wrong: fix the question, don't copy the letter.`;
    if (copiedAnswer(q, book)) return `it is marked ${q.demand}, but its right answer is copied from the book, so it only tests recall. Put the idea in a new setting, so the answer has to be worked out.`;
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
    out[i] = { ...q, options, correct: least, blind: least };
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
  // No more recall than the board asks: the first ones in the order are kept.
  const mcqs = questions.filter((q) => q.type === "mcq").length;
  let recall = 0;
  for (const [i, q] of questions.entries()) {
    const book = passages.get(q.slo);
    const tooEasy = q.type === "mcq" && q.demand === "recall" && ++recall > mostRecall(mcqs);
    const wrong = stems.has(bare(q.stem))
      ? "it is the same as an earlier question."
      : tooEasy
        ? `it is recall, and a test of ${mcqs} MCQs may have ${mostRecall(mcqs) || "no"} recall question${mostRecall(mcqs) === 1 ? "" : "s"}. Write it at the demand the plan gave.`
        : fault(q, book);
    if (wrong) {
      left.push(`Question ${i + 1}: ${wrong}`);
      continue;
    }
    stems.add(bare(q.stem));
    kept.push({
      ...q,
      quote: q.quote !== undefined ? fromBook(q.quote, book!)! : nearestLine(q, book!),
      marks: q.type === "mcq" ? 1 : q.points!.length,
      parts: q.parts?.map((p) => ({ ...p, text: p.text.replace(/^\(?(?:[a-h]|i{1,3}|iv|v|vi)\)\s*|^[a-h]\.\s+/i, "") })),
    });
  }
  return { questions: spread(kept), left };
}
