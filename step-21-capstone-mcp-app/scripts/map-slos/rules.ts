// The rules of the map and the packet, with no database and no network.

export type Coverage = "full" | "partial" | "none";

export type Judged = { passageId: number; coverage: Coverage; reason: string; score: number };

// One source's coverage of an SLO, from its judged passages. Two partial
// passages are not counted as full: only a person can say they add up.
export function combine(judged: Judged[]): Coverage {
  if (judged.some((j) => j.coverage === "full")) return "full";
  return judged.some((j) => j.coverage === "partial") ? "partial" : "none";
}

export type Ranked = {
  rank: number;        // AKU-EB's: 1 key textbook, 2 reference book, 3 website
  coverage: Coverage;  // this passage's
  rowCoverage: Coverage; // its source's, as approved
  score: number;
  book: string;
  chapter: string;
  pageFrom: number;
  pageTo: number;
  text: string;
};

export type Packet = {
  slo: { code: string; text: string; level: string };
  command_word: { word: string; rule: string };
  depth_note: string | null;
  coverage: "full" | "partial" | "not_covered";
  passages: { rank: number; coverage: "full" | "partial"; citation: { book: string; chapter: string; pages: string }; text: string }[];
};

// Only for the size shown in the log: passages are never cut to fit.
const tokens = (s: string) => Math.ceil(s.length / 4);

// The lowest ranks needed: rank 1 alone when it is full, and each further rank
// only while nothing so far is full.
export function ranksToUse(rows: { rank: number; rowCoverage: Coverage }[]): number[] {
  const used: number[] = [];
  for (const rank of [...new Set(rows.filter((r) => r.rowCoverage !== "none").map((r) => r.rank))].sort()) {
    used.push(rank);
    if (rows.some((r) => r.rank === rank && r.rowCoverage === "full")) break;
  }
  return used;
}

export function buildPacket(head: Omit<Packet, "coverage" | "passages">, rows: Ranked[]): { packet: Packet; tokens: number } {
  const ranks = ranksToUse(rows);
  const order = (a: Ranked, b: Ranked) => a.rank - b.rank || Number(b.coverage === "full") - Number(a.coverage === "full") || b.score - a.score;
  const usable = rows.filter((r) => ranks.includes(r.rank) && r.rowCoverage !== "none" && r.coverage !== "none").sort(order);

  // Every approved passage that teaches it, whole: the student gets the full book
  // content for this SLO.
  const passages = usable.map((r) => ({
    rank: r.rank,
    coverage: r.coverage as "full" | "partial",
    citation: { book: r.book, chapter: r.chapter, pages: r.pageFrom === r.pageTo ? `${r.pageFrom}` : `${r.pageFrom}-${r.pageTo}` },
    text: r.text,
  }));
  const coverage = passages.length === 0 ? "not_covered" : usable.some((r) => r.rowCoverage === "full") ? "full" : "partial";
  return { packet: { ...head, coverage, passages }, tokens: passages.reduce((sum, p) => sum + tokens(p.text), 0) };
}
