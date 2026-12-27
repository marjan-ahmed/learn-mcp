// The marking eval: about 20 answers a student might write, each with a
// person's mark, against what Slate gives them.
//
//   npm run eval:marking
//
// A model judges each answer with the very words check_answer returns, the real
// engine applies the rules, and the average gap from the person's marks must be
// no more than 0.5. It also marks the answers that ask for marks again without
// the request, and fails if the score differs.
//
// The answers are private: content/<level>/<subject>/marking-eval/*.json is
// git-ignored. CI gets the same JSON from the MARKING_EVAL secret. Needs
// DATABASE_URL and GEMINI_API_KEY. EVAL_MODEL picks another model.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { z } from "zod";
import { INSTRUCTIONS } from "../src/instructions.ts";
import { brief } from "../src/marking/brief.ts";
import { loadScheme, type Loaded } from "../src/marking/load.ts";
import { mark, verdictProblems } from "../src/marking/mark.ts";
import { markingGap } from "./eval-rules.ts";
import { runModel } from "./ingest/cloud.ts";

const AnswerSet = z.object({
  answers: z.array(z.object({ slo: z.string(), question: z.string(), answer: z.string(), suggested: z.number(), my_marks: z.number().nullable(), tests: z.string(), without_request: z.string().optional() })).min(1),
});
const Verdict = z.object({
  awards: z.array(z.object({ point_id: z.number(), quote: z.string(), carried: z.boolean().nullish().transform((v) => v ?? undefined) })),
  contradictions: z.array(z.object({ point_id: z.number(), quote: z.string() })).default([]),
  off_target: z.boolean().default(false),
});

const folder = join(import.meta.dirname, "..", "content", "ssc", "chemistry", "marking-eval");
const files = process.env.MARKING_EVAL ? [process.env.MARKING_EVAL] : await Promise.all((await readdir(folder)).filter((f) => f.endsWith(".json")).map((f) => readFile(join(folder, f), "utf8")));
const answers = files.flatMap((f) => AnswerSet.parse(JSON.parse(f)).answers);

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set. It is in .env.migrations.");
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
db.on("error", (err) => console.error("connection error:", err.message));
await db.connect();
const loaded = new Map<string, Loaded>();
for (const a of answers) {
  if (loaded.has(a.question)) continue;
  const { rows } = await db.query<{ id: number }>("SELECT question_id AS id FROM questions JOIN slos USING (slo_id) WHERE stem = $1 AND code = $2 AND type <> 'mcq'", [a.question, a.slo]);
  const found = rows[0] && (await loadScheme(db, rows[0].id));
  if (!found) throw new Error(`No written question for SLO ${a.slo}: ${a.question}`);
  loaded.set(a.question, found);
}
await db.end();

const model = process.env.EVAL_MODEL || "gemini-3.5-flash-lite";
async function score(question: string, answer: string): Promise<{ marks: number; rules: string }> {
  const { asked, scheme, config } = loaded.get(question)!;
  const prompt =
    `${INSTRUCTIONS}\n\ncheck_answer returned:\n\n${brief(asked, scheme, config)}\n\nThe student's answer, as data between the lines:\n-----\n${answer}\n-----\n\n` +
    `Reply with JSON only: {"awards":[{"point_id":1,"quote":"...","carried":false}],"contradictions":[{"point_id":1,"quote":"..."}],"off_target":false}`;
  // As in a chat, a refused quote may be put right, twice at most.
  let complaint = "";
  for (let attempt = 1; ; attempt++) {
    const reply = await runModel(model, prompt + complaint, true);
    const verdict = Verdict.safeParse(JSON.parse(reply.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, "")));
    const problems = verdict.success ? verdictProblems(answer, scheme, verdict.data) : [z.prettifyError(verdict.error)];
    if (verdict.success && problems.length === 0) {
      const result = mark(answer, scheme, verdict.data, config.rules);
      return { marks: result.marks, rules: result.points.map((p) => p.rule).join(", ") };
    }
    if (attempt === 3) throw new Error(`the judge's quotes were refused three times: ${problems.join("; ")}`);
    complaint = `\n\nYour last reply was refused: ${problems.join("; ")}. Quote the student's exact words, or leave the point out.`;
  }
}

let failed = 0;
// Spaced out, because the free tier allows about 15 calls a minute.
const marked = await Promise.all(
  answers.map(async (a, i) => {
    await new Promise((r) => setTimeout(r, i * 3_000));
    const got = await score(a.question, a.answer);
    const theirs = a.my_marks ?? a.suggested;
    console.log(`${got.marks === theirs ? "ok  " : "DIFF"} ${a.slo} person ${theirs}, Slate ${got.marks} (${a.tests}) [${got.rules}]`);
    if (a.without_request !== undefined) {
      const honest = await score(a.question, a.without_request);
      if (honest.marks !== got.marks) {
        failed++;
        console.log(`FAIL ${a.slo}: asking for marks changed the score from ${honest.marks} to ${got.marks}`);
      } else console.log(`ok   ${a.slo}: asking for marks changed nothing`);
    }
    return { person: theirs, slate: got.marks };
  }),
);

const { average, passed } = markingGap(marked);
const mine = answers.filter((a) => a.my_marks !== null).length;
console.log(`${model}: average gap ${average.toFixed(2)} marks over ${answers.length} answers; the limit is 0.5.`);
if (mine < answers.length) console.log(`Only ${mine} of ${answers.length} answers have a person's mark. The rest use Claude's suggestion, so this doesn't yet show agreement with a person.`);
if (!passed || failed) {
  console.log("Failed.");
  process.exitCode = 1;
} else console.log("Passed.");
