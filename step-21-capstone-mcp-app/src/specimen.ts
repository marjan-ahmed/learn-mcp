// Chooses the questions of one specimen exam, the way the board mixes a paper:
// two of a topic's five MCQs, and about one written question in three, are the
// board's own from different years; the rest are Slate's. It only chooses: which
// questions may be used at all is the database's business (db/neon/0013).

export type Candidate = {
  question_id: number;
  origin: "slate" | "board";
  // The year of the board's paper; null for Slate's own.
  paper_year: number | null;
  idea_id: number | null;
  // How many times this student has answered it.
  tried: number;
};

const BOARD_MCQS_IN_FIVE = 2;
const MOST_MCQS_FROM_ONE_PAPER = 4;

function shuffled<T>(list: T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

// One exam's choices so far. Make a new one for each exam.
export class Picker {
  private used = new Set<number>();
  // Kept apart: the board often asks an idea as an MCQ and again in Paper II.
  private ideas = { mcq: new Set<number>(), written: new Set<number>() };
  private fromYear = new Map<number, number>();
  private written = 0;
  private boardWritten = 0;
  private start: number;
  private random: () => number;

  constructor(random: () => number = Math.random) {
    this.random = random;
    // Which written questions are the board's changes from exam to exam.
    this.start = Math.floor(random() * 3);
  }

  pick(type: "mcq" | "crq" | "erq", from: Candidate[], count: number): number[] {
    const pool = shuffled(
      from.filter((q) => !this.used.has(q.question_id)),
      this.random,
    );
    const ideas = this.ideas[type === "mcq" ? "mcq" : "written"];
    const chosen: Candidate[] = [];
    const take = (q: Candidate) => {
      chosen.push(q);
      this.used.add(q.question_id);
      if (q.idea_id !== null) ideas.add(q.idea_id);
      if (type === "mcq" && q.paper_year !== null) this.fromYear.set(q.paper_year, (this.fromYear.get(q.paper_year) ?? 0) + 1);
    };
    const left = () => pool.filter((q) => !this.used.has(q.question_id));
    const year = (q: Candidate) => this.fromYear.get(q.paper_year ?? 0) ?? 0;
    const fresh = (q: Candidate) => q.idea_id === null || !ideas.has(q.idea_id);

    // The board's first. One paper never gives too many, nor two in one topic.
    for (let want = this.boardShare(type, count); want > 0; want--) {
      const best = left()
        .filter((q) => q.origin === "board" && fresh(q) && (type !== "mcq" || (year(q) < MOST_MCQS_FROM_ONE_PAPER && !chosen.some((c) => c.paper_year === q.paper_year))))
        .sort((a, b) => a.tried - b.tried || year(a) - year(b))[0];
      if (best) take(best);
    }
    // Then Slate's: not tried yet, on an idea not used yet, and one that follows
    // the board's pattern before a plain one.
    while (chosen.length < count) {
      const rest = left();
      const own = rest.filter((q) => q.origin === "slate");
      const best = (own.length ? own : rest).sort((a, b) => a.tried - b.tried || Number(fresh(b)) - Number(fresh(a)) || Number(b.idea_id !== null) - Number(a.idea_id !== null))[0];
      if (!best) break;
      take(best);
    }
    if (type !== "mcq") {
      this.written += count;
      this.boardWritten += chosen.filter((q) => q.origin === "board").length;
    }
    // Mixed up, so a question's place doesn't say whose it is.
    return shuffled(chosen, this.random).map((q) => q.question_id);
  }

  private boardShare(type: string, count: number): number {
    if (type === "mcq") return Math.round((count * BOARD_MCQS_IN_FIVE) / 5);
    return Math.max(0, Math.floor((this.written + count + this.start) / 3) - this.boardWritten);
  }
}

const ROMAN = ["", "I", "II", "III"];

// "AKU-EB 2024, Paper I, question 4, and again in 2026"
export function sourceLabel(q: { origin: string; paper_year: number | null; paper_no: number | null; paper_question: string | null; also_in: string[] }): string {
  if (q.origin !== "board") return "Slate's own";
  const again = [...new Set(q.also_in.map((ref) => ref.split("-")[0]))];
  return `AKU-EB ${q.paper_year}, Paper ${ROMAN[q.paper_no ?? 0] ?? q.paper_no}, question ${q.paper_question}${again.length ? `, and again in ${again.join(" and ")}` : ""}`;
}

// A short test on one SLO, for a student who has just finished it.
export type Near = Candidate & {
  // 0 is the SLO itself. Then the SLOs before it in the topic, nearest first,
  // because the student has met those; then the ones after it in its section.
  distance: number;
};
export const SHORT_SLO = { mcq: 4, written: 1 };
export const SHORT_TOPIC = { mcq: 5, written: 2 };

// The SLO's own questions first, the board's before Slate's until half the test is
// the board's. Neighbours only fill what is left. Few SLOs have five of their own.
export function pickShort(pools: { mcq: Near[]; written: Near[] }, random: () => number = Math.random): Near[] {
  const boardMost = Math.ceil((SHORT_SLO.mcq + SHORT_SLO.written) / 2);
  let fromBoard = 0;
  const take = (from: Near[], count: number): Near[] => {
    const rest = shuffled(from, random);
    const chosen: Near[] = [];
    while (chosen.length < count && rest.length > 0) {
      const second = fromBoard < boardMost ? "slate" : "board";
      rest.sort((a, b) => Number(a.distance > 0) - Number(b.distance > 0) || a.tried - b.tried || Number(a.origin === second) - Number(b.origin === second) || a.distance - b.distance);
      const best = rest.shift()!;
      chosen.push(best);
      if (best.origin === "board") fromBoard++;
    }
    return chosen;
  };
  // The written one chooses first, so the MCQs can't use up the board's share.
  const written = take(pools.written, SHORT_SLO.written);
  return [...take(pools.mcq, SHORT_SLO.mcq), ...written];
}
