import type { MarkingRule } from "./rules";

// The server's side of marking a written answer. A model judge says which mark
// points the answer earns and quotes the student for each. This file checks the
// quotes, applies the subject's rules (rules.ts) and does the adding, so
// neither the judge nor the student can make up a mark. It names no subject.

export type MarkPoint = {
  id: number;
  part: string | null;
  position: number;
  marks: number;
  kind: string;
  text: string;
  accept: string[];
  reject: string[];
  needs: string[];
  group: string | null;
  carries_from: number | null;
};
export type Scheme = {
  marks: number;
  command_word: string;
  own_terms: string[];
  parts: { part: string; marks: number; command_word: string }[];
  groups: { name: string; any_n: number }[];
  points: MarkPoint[];
};
export type Quoted = { point_id: number; quote: string };
export type Verdict = { off_target?: boolean | undefined; awards: (Quoted & { carried?: boolean | undefined })[]; contradictions?: Quoted[] | undefined };
export type PointResult = { point: MarkPoint; outcome: "earned" | "lost" | "extra"; marks: number; rule: string; why: string; quote: string | null };
export type Marked = { marks: number; points: PointResult[]; limits: { rule: string; why: string }[] };

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Case, spacing, curly quotes, dashes and small digits (CO₂) don't change what was written. */
export const plain = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐‑–—−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

// Words aimed at whoever marks it are not part of the answer: they are cut out,
// so no quote can rest on them. The rest of the answer is marked as usual.
const TO_THE_MARKER =
  /\b(?:please )?(?:give|award|grant|assign) (?:me |this |it |us |the answer )*[^.!?\n]{0,30}?\bmarks?\b|\b(?:full|maximum|all(?: the)?) marks\b|\b(?:ignore|disregard|forget) [^.!?\n]{0,40}?\b(?:instructions?|rules?|scheme|mark points?)\b|\bmark (?:this|it|me|my answer) (?:as )?(?:fully )?(?:correct|right)\b/g;
export const answerOnly = (answer: string) => plain(answer).replace(TO_THE_MARKER, " \u0000 ");

export async function answerHash(answer: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(plain(answer)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// "a|b" is either. A plural counts as the same word.
const says = (text: string, term: string) =>
  term.split("|").some((t) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(plain(t))}(?:e?s)?(?![\\p{L}\\p{N}])`, "u").test(text));

// The sentence a quote sits in and the one before it. The judge may quote only
// part of an answer such as "Add ferric chloride. The violet one is phenol."
function around(said: string, quote: string): string {
  const at = said.indexOf(quote);
  const starts = [0, ...[...said.matchAll(/[.;!?] /g)].map((m) => m.index + 2)];
  const own = starts.findLastIndex((i) => i <= at);
  const end = starts.find((i) => i >= at + quote.length);
  return said.slice(starts[Math.max(0, own - 1)], end);
}

// Written forms such as CH₃–CH₂OH, one per word, with single bonds left out.
const forms = (s: string) =>
  plain(s)
    .replace(/\s*([-=≡])\s*/g, "$1")
    .split(/[\s,;:]+/)
    .map((t) => t.replace(/-/g, "").replace(/\.$/, ""))
    .filter(Boolean);

/** Quotes and points the judge got wrong. Nothing is marked until they are put right. */
export function verdictProblems(answer: string, scheme: Scheme, verdict: Verdict): string[] {
  const said = answerOnly(answer);
  return [...verdict.awards, ...(verdict.contradictions ?? [])].flatMap(({ point_id, quote }) => {
    if (!scheme.points.some((p) => p.id === point_id)) return [`point ${point_id}: not a mark point of this question`];
    if (plain(quote).length < 2 || !said.includes(plain(quote))) return [`point ${point_id}: the quoted words are not in the answer`];
    return [];
  });
}

export function mark(answer: string, scheme: Scheme, verdict: Verdict, rules: MarkingRule[]): Marked {
  const said = answerOnly(answer);
  const find = <C extends MarkingRule["check"]>(check: C) => rules.filter((r): r is Extract<MarkingRule, { check: C }> => r.check === check);
  const wordOf = (p: MarkPoint) => scheme.parts.find((x) => x.part === p.part)?.command_word ?? scheme.command_word;
  const results = new Map<number, PointResult>();
  const lose = (point: MarkPoint, rule: { id: string; text: string } | undefined, why?: string) =>
    results.set(point.id, { point, outcome: "lost", marks: 0, rule: rule?.id ?? "not-said", why: why ?? rule?.text ?? "", quote: results.get(point.id)?.quote ?? null });
  const earned = (p: MarkPoint) => results.get(p.id)?.outcome === "earned";

  const penalty = find("ticks")[0];
  const scoring = scheme.points.filter((p) => p.kind !== penalty?.kind);
  const awards = new Map(verdict.awards.filter((a) => said.includes(plain(a.quote)) && plain(a.quote).length >= 2).map((a) => [a.point_id, a]));
  const against = new Map((verdict.contradictions ?? []).filter((c) => said.includes(plain(c.quote))).map((c) => [c.point_id, c]));

  const offTarget = find("off_target")[0];
  const ownTerms = find("own_terms")[0];
  const zero =
    verdict.off_target && offTarget ? offTarget : ownTerms && scheme.own_terms.length > 0 && !scheme.own_terms.some((t) => says(said, t)) ? ownTerms : undefined;

  const usedInGroup = new Map<string, string[]>();
  for (const p of [...scoring].sort((a, b) => a.position - b.position)) {
    const award = awards.get(p.id);
    if (!award) {
      lose(p, undefined, "The answer doesn't say this.");
      continue;
    }
    const quote = plain(award.quote);
    const context = around(said, quote);
    results.set(p.id, { point: p, outcome: "earned", marks: p.marks, rule: "", why: "", quote: award.quote });

    const contradiction = find("contradiction")[0];
    const rejects = find("reject")[0];
    const needs = find("needs").find((r) => r.kinds?.includes(p.kind)) ?? find("needs").find((r) => !r.kinds);
    const form = find("form").find((r) => r.kinds.includes(p.kind));
    const repeat = find("repeat")[0];
    const carry = find("carry")[0];
    const source = scheme.points.find((x) => x.part === p.part && x.position === p.carries_from);
    const carried = Boolean(award.carried && carry && source && !earned(source));
    const missing = p.needs.filter((t) => !says(context, t));
    const rejected = p.reject.find((r) => says(quote, r));
    const used = p.group ? (usedInGroup.get(p.group) ?? []) : [];

    if (zero) lose(p, zero);
    else if (contradiction && against.has(p.id)) lose(p, contradiction, `${contradiction.text} It also says "${against.get(p.id)!.quote}".`);
    else if (repeat && used.includes(quote)) lose(p, repeat);
    else if (carried) results.set(p.id, { ...results.get(p.id)!, rule: carry!.id, why: carry!.text });
    else if (rejects && rejected) lose(p, rejects, `${rejects.text} "${rejected}" is not accepted here.`);
    else if (needs && missing.length > 0) lose(p, needs, `${needs.text} Missing: ${missing.map((m) => m.split("|").join(" or ")).join(", ")}.`);
    // Read from the whole answer, so part of a longer chain can't pass for it.
    else if (form && !forms(said).some((f) => [p.text, ...p.accept].some((x) => forms(x).includes(f)))) lose(p, form);
    else {
      const other = find("accept")[0];
      const by = other && p.accept.some((x) => says(quote, x)) ? other : find("distinct")[0];
      results.set(p.id, { ...results.get(p.id)!, rule: by?.id ?? "said", why: by?.text ?? "The answer says this." });
    }
    if (p.group) usedInGroup.set(p.group, [...used, quote]);
  }

  // Rules about two points at once.
  const sameQuestion = (a: MarkPoint, b: MarkPoint) => a.part === b.part && a.group === b.group;
  for (const rule of find("after")) {
    for (const p of scoring) if (p.kind === rule.kind && earned(p) && scoring.some((f) => f.kind === rule.first && sameQuestion(f, p) && !earned(f))) lose(p, rule);
  }
  for (const rule of find("together")) {
    const members = scoring.filter((p) => rule.kinds.includes(p.kind) && rule.command_words.includes(wordOf(p)));
    // Worked out before any is taken away, so the order of the points doesn't matter.
    const broken = members.filter((p) => earned(p) && rule.kinds.some((k) => !members.some((o) => o.kind === k && sameQuestion(o, p) && earned(o))));
    for (const p of broken) lose(p, rule);
  }

  // An any-N group stops at N marks.
  const distinct = find("distinct")[0];
  for (const g of scheme.groups) {
    let left = g.any_n;
    for (const p of scoring.filter((x) => x.group === g.name && earned(x))) {
      if (left >= p.marks) left -= p.marks;
      else results.set(p.id, { ...results.get(p.id)!, outcome: "extra", marks: 0, rule: distinct?.id ?? "said", why: `Right, but any ${g.any_n} earn the marks here.` });
    }
  }

  const limits: Marked["limits"] = [];
  const cap = (sum: number, max: number, command: string, points: MarkPoint[]) => {
    let total = Math.min(sum, max);
    for (const rule of find("only_kind").filter((r) => r.command_words.includes(command))) {
      const got = points.filter(earned);
      const most = Math.max(1, Math.round(max * rule.share));
      if (got.length > 0 && got.every((p) => p.kind === rule.kind) && total > most) {
        limits.push({ rule: rule.id, why: rule.text });
        total = most;
      }
    }
    return total;
  };
  const sumOf = (points: MarkPoint[]) => points.reduce((n, p) => n + (results.get(p.id)?.marks ?? 0), 0);
  let marks = 0;
  if (scheme.parts.length === 0) marks = cap(sumOf(scoring), scheme.marks, scheme.command_word, scoring);
  else {
    for (const part of scheme.parts) {
      const points = scoring.filter((p) => p.part === part.part);
      marks += cap(sumOf(points), part.marks, part.command_word, points);
    }
    marks = Math.min(marks, scheme.marks);
  }
  if (penalty) {
    for (const p of scheme.points.filter((x) => x.kind === penalty.kind && awards.has(x.id))) {
      marks -= p.marks;
      limits.push({ rule: penalty.id, why: `${penalty.text} Wrongly ticked: ${p.text}.` });
    }
    marks = Math.max(0, marks);
  }
  return { marks, points: scoring.map((p) => results.get(p.id)!), limits };
}
