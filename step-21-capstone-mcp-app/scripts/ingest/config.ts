// The content files of one subject, checked before anything is loaded. A new
// subject is a new folder of these files, never new code.
//
//   content/<level>/<subject>/subject.json                 sources, topics, papers
//   content/<level>/<subject>/syllabus/slos-<grade>.json    SLOs, in our own words
//   content/<level>/<subject>/syllabus/slos-<grade>-<year>.json   an older syllabus, for the code map
//   content/<level>/<subject>/syllabus/pacing-<grade>.json  periods per subtopic, when there is a guide
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { MarkingConfig } from "../../src/marking/rules.ts";

const slug = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const count = z.number().int().positive();

const Source = z.strictObject({
  slug,
  title: z.string().min(1),
  publisher: z.string().min(1),
  edition: z.string().nullable(),
  kind: z.enum(["book", "website"]),
  aku_rank: z.number().int().min(1).max(3),
  file: z.string().regex(/^books\/[\w.-]+\.pdf$/).optional(),
  url: z.url().optional(),
  // Text to strip from every OCR'd page: whole lines that match, ignoring case.
  watermarks: z.array(z.string()).default([]),
  running_headers: z.array(z.string()).default([]),
  // Each chapter's first PDF page and name, for a book whose page headings
  // don't give them reliably. Empty: take the names from the headings.
  chapters: z.array(z.strictObject({ page: count, title: z.string().min(1) })).default([]),
});
export type Source = z.infer<typeof Source>;

const Section = z.strictObject({
  type: z.enum(["mcq", "crq", "erq"]),
  count,
  marks_each: count,
  // One list of topic numbers per choice: two lists mean either/or.
  choices: z.array(z.array(count).min(1)).min(1),
});

const Grade = z.strictObject({
  syllabus: z.strictObject({ edition: z.string() }),
  topics: z.array(z.strictObject({ number: count, title: z.string().min(1), free: z.boolean().default(false) })).min(1),
  sources: z.array(Source),
  blueprint: z.strictObject({
    edition: z.string(),
    papers: z.array(z.strictObject({ paper: count, minutes: count, marks: count, sections: z.array(Section).min(1) })),
  }),
});

export const SubjectConfig = z
  .strictObject({
    level: z.enum(["ssc", "hssc"]),
    subject: slug,
    name: z.string().min(1),
    language: z.string(),
    // What an answer to each command word must do, and where the rule is from.
    command_words: z.record(z.string(), z.strictObject({ rule: z.string().min(1), source: z.string().min(1) })),
    // Where a student can read the board's own words for them.
    command_word_guide: z.strictObject({ title: z.string().min(1), url: z.url() }).optional(),
    // How this subject's answers are marked. The engine names no subject.
    marking: MarkingConfig.optional(),
    grades: z.record(z.string().regex(/^(9|10|11|12)$/), Grade),
  })
  .superRefine((config, ctx) => {
    for (const [grade, g] of Object.entries(config.grades)) {
      const topics = new Set(g.topics.map((t) => t.number));
      for (const p of g.blueprint.papers) {
        // Either/or counts once: the student answers one of the choices.
        const total = p.sections.reduce((n, s) => n + s.count * s.marks_each, 0);
        if (total !== p.marks) ctx.addIssue({ code: "custom", message: `grade ${grade} paper ${p.paper}: sections add to ${total}, not ${p.marks}` });
        for (const t of p.sections.flatMap((s) => s.choices.flat())) {
          if (!topics.has(t)) ctx.addIssue({ code: "custom", message: `grade ${grade} paper ${p.paper}: no topic ${t}` });
        }
      }
    }
  });
export type SubjectConfig = z.infer<typeof SubjectConfig>;

const Slo = z.strictObject({
  code: z.string().min(1).max(20),
  text: z.string().min(1),
  command_word: z.string().min(1),
  level: z.enum(["remember", "understand", "apply", "analyse", "evaluate"]),
  depth_note: z.string().nullable(),
  // AKU-EB's own wording. Leave out until AKU-EB has given written permission to show it.
  official_text: z.string().min(1).max(600).optional(),
  examined: z.boolean(),
});

export const SloFile = z.strictObject({
  syllabus: z.string(),
  topics: z.array(z.strictObject({ number: count, subtopics: z.array(z.strictObject({ number: count, title: z.string().min(1), slos: z.array(Slo).min(1) })) })),
});

export const OldSloFile = z.strictObject({ syllabus: z.string(), slos: z.array(z.strictObject({ code: z.string().min(1).max(20), text: z.string().min(1) })).min(1) });

export const PacingFile = z.strictObject({ edition: z.string(), periods: z.array(z.strictObject({ topic: count, subtopic: count, periods: count })).min(1) });

export async function readJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(JSON.parse(await readFile(path, "utf8")));
  if (!parsed.success) throw new Error(`${path}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export async function loadSubject(root: string, level: string, subject: string, grade: number) {
  const dir = join(root, "content", level, subject);
  const config = await readJson(join(dir, "subject.json"), SubjectConfig);
  if (config.level !== level || config.subject !== subject) throw new Error(`subject.json says ${config.level}/${config.subject}, but it sits in ${level}/${subject}.`);
  const forGrade = config.grades[String(grade)];
  if (!forGrade) throw new Error(`subject.json has no grade ${grade}. It has: ${Object.keys(config.grades).join(", ")}.`);
  return { dir, config, grade: forGrade };
}

// content/<level>/<subject>/questions/*.json: our own practice questions. The
// folder is git-ignored, because the answer keys must not be public.
const sloCode = z.string().min(1).max(20);
const Part = z.string().regex(/^[a-z]$/);
const MarkPoint = z.strictObject({
  text: z.string().min(1),
  part: Part.nullable().default(null),
  marks: count.default(1),
  // What sort of point it is, which the subject's marking rules go by.
  kind: z.string().regex(/^[a-z][a-z_]*$/).default("point"),
  accept: z.array(z.string().min(1)).default([]),
  reject: z.array(z.string().min(1)).default([]),
  // Words the answer must use; "a|b" means either.
  needs: z.array(z.string().min(1)).default([]),
  group: z.string().min(1).nullable().default(null),
  // The position (from 1) of the earlier point in the same part it builds on.
  carries_from: count.nullable().default(null),
  // The approved passage that says it, by book and its page range.
  cite: z.array(z.strictObject({ source: slug, pages: z.string().regex(/^\d+-\d+$/) })).default([]),
});
// A past-paper question, as year-paper-question: 2024-1-13 or 2025-2-6a.
const PaperRef = z.string().regex(/^20\d\d-[12]-\d{1,2}[a-z]?$/);
// Whose question it is. All optional and with no defaults, so a file written
// before specimen exams keeps its hash, and its approvals.
const origin = {
  // What it tests: a slug in trends-<grade>.json.
  idea: slug.optional(),
  // One of the board's own, word for word, and any later paper that set it again.
  board: z.strictObject({ year: z.number().int().min(2000).max(2100), paper: count, question: z.string().regex(/^\d{1,2}[a-z]?$/), also: z.array(PaperRef).optional() }).optional(),
  // Ours, built on these board questions, from two years or more.
  modelled_on: z
    .array(PaperRef)
    .refine((refs) => new Set(refs.map((r) => r.slice(0, 4))).size >= 2, "Name board questions from at least two years.")
    .optional(),
};
const Written = z
  .strictObject({
    ...origin,
    slo: sloCode,
    type: z.enum(["crq", "erq"]),
    stem: z.string().min(1),
    marks: count,
    command_word: z.string().min(1),
    own_terms: z.array(z.string().min(1)).default([]),
    parts: z.array(z.strictObject({ part: Part, marks: count, command_word: z.string().min(1), text: z.string().min(1) })).default([]),
    // "Any 2 of these": the group's name and how many marks it can earn.
    groups: z.record(z.string(), count).default({}),
    points: z.array(MarkPoint).min(1),
  })
  .superRefine((q, ctx) => {
    const say = (message: string) => ctx.addIssue({ code: "custom", message: `${q.slo} "${q.stem.slice(0, 40)}": ${message}` });
    // A wrong tick's marks are taken away, so they don't count here.
    const most = (part: string | null) => {
      const points = q.points.filter((p) => p.kind !== "wrong_tick" && (part === null || p.part === part));
      const grouped = Object.entries(q.groups).reduce((n, [g, any]) => n + Math.min(any, points.filter((p) => p.group === g).reduce((m, p) => m + p.marks, 0)), 0);
      return grouped + points.filter((p) => p.group === null).reduce((n, p) => n + p.marks, 0);
    };
    if (most(null) < q.marks) say("its points can't earn all its marks");
    for (const p of q.points) if (p.group !== null && !(p.group in q.groups)) say(`no group ${p.group}`);
    if (q.parts.length === 0) return q.points.some((p) => p.part !== null) ? say("a point names a part the question doesn't have") : undefined;
    if (q.parts.reduce((n, p) => n + p.marks, 0) !== q.marks) say("its parts don't add up to its marks");
    for (const p of q.parts) if (most(p.part) < p.marks) say(`part ${p.part}'s points can't earn its marks`);
    if (q.points.some((p) => !q.parts.some((x) => x.part === p.part))) say("every point needs one of the question's parts");
  });
export type Written = z.infer<typeof Written>;

export const QuestionsFile = z.strictObject({
  written_by: z.string(),
  questions: z.array(
    z.discriminatedUnion("type", [
      z.strictObject({
        ...origin,
        slo: sloCode,
        type: z.literal("mcq"),
        stem: z.string().min(1),
        correct: z.enum(["A", "B", "C", "D"]),
        options: z.array(z.strictObject({ text: z.string().min(1), why_wrong: z.string().optional() })).length(4),
      }),
      Written,
    ]),
  ),
});

// content/<level>/<subject>/trends-<grade>.json: which ideas the board has asked,
// and in which papers. Our own words, with none of the papers' text, so it is public.
const Printed = z.strictObject({ paper: count, question: z.string().min(1) });
export const TrendsFile = z.strictObject({
  written_by: z.string(),
  note: z.string(),
  papers: z.array(z.number().int()).min(1),
  // Pairs of questions with nearly the same words.
  verbatim: z.array(z.tuple([PaperRef, PaperRef])),
  // No SLO means it is outside the syllabus now: kept as a record, never loaded.
  ideas: z.array(
    z.strictObject({ idea: slug, topic: count, slos: z.array(sloCode), title: z.string().min(1), trap: z.string().min(1).nullable(), asked: z.array(Printed.extend({ year: z.number().int().min(2000).max(2100) })), model_2027: z.array(Printed) }),
  ),
});

// content/<level>/<subject>/structures-<grade>.json: molecules an SLO's card
// draws, as SMILES. The formula is there to check the string against.
export const StructuresFile = z.strictObject({
  written_by: z.string(),
  structures: z.array(z.strictObject({ slo: sloCode, name: z.string().min(1).max(80), smiles: z.string().min(1).max(120), formula: z.string().min(1), note: z.string().max(160).nullable() })),
});
