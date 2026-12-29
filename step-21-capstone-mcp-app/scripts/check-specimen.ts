// npm run check:specimen -- --subject chemistry --grade 10
//
// Reads the question files and says what a person should look at before
// approving them. It changes nothing and needs no database.
//
//   copied     eight words in a row that also stand in a past paper, in one of
//              ours. The papers' text goes in the git-ignored
//              books/past-papers/text/*.txt; without it this check can't run.
//   built on   one of ours that follows no board question, or an unknown idea
//   traps      a wrong option with no reason
//   giveaways  the right answer is the longest option, or one letter, too often
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadSubject, QuestionsFile, readJson, TrendsFile } from "./ingest/config.ts";

const { values } = parseArgs({ options: { level: { type: "string", default: "ssc" }, subject: { type: "string", default: "chemistry" }, grade: { type: "string", default: "10" } } });
const grade = Number(values.grade);
const { dir } = await loadSubject(join(import.meta.dirname, ".."), values.level, values.subject, grade);
const IN_A_ROW = 8;

const words = (text: string) => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const runs = (text: string) => {
  const w = words(text);
  return w.slice(IN_A_ROW - 1).map((_, i) => w.slice(i, i + IN_A_ROW).join(" "));
};

const ideas = new Map((await readJson(join(dir, `trends-${grade}.json`), TrendsFile)).ideas.map((i) => [i.idea, i]));
const folder = join(dir, "questions");
const files = (await readdir(folder)).filter((f) => f.endsWith(".json"));
const questions = (await Promise.all(files.map(async (file) => (await readJson(join(folder, file), QuestionsFile)).questions.map((q) => ({ ...q, file }))))).flat();

const problems: string[] = [];
const say = (q: { file: string; slo: string; stem: string }, what: string) => problems.push(`${q.file} SLO ${q.slo} "${q.stem.replaceAll("\n", " ").slice(0, 50)}": ${what}`);

const texts = join(dir, "books", "past-papers", "text");
const papers = existsSync(texts) ? await Promise.all((await readdir(texts)).filter((f) => f.endsWith(".txt")).map((f) => readFile(join(texts, f), "utf8"))) : [];
const printed = new Set(papers.flatMap(runs));

const stems = new Set<string>();
for (const q of questions) {
  if (stems.has(q.stem + q.slo) && q.stem.length > 40) say(q, "the same question is there twice");
  stems.add(q.stem + q.slo);
  const idea = q.idea ? ideas.get(q.idea) : undefined;
  if (q.idea && !idea) say(q, `no idea ${q.idea} in trends-${grade}.json`);
  if (idea && String(idea.topic) !== q.slo.split(".")[0]) say(q, `its idea is in topic ${idea.topic}, so it won't load`);
  if (idea && !idea.slos.includes(q.slo)) say(q, `its SLO is not one of the idea's: ${idea.slos.join(", ")}`);
  if (q.type === "mcq") for (const [i, o] of q.options.entries()) if ((o.why_wrong === undefined) !== ("ABCD"[i] === q.correct)) say(q, `option ${"ABCD"[i]}: every wrong option needs a reason, and the right one none`);
  if (q.board) continue;
  if (q.idea && !q.modelled_on) say(q, "it doesn't name the board questions it follows");
  const parts = q.type === "mcq" ? q.options.map((o) => o.text) : q.parts.map((p) => p.text);
  for (const text of [q.stem, ...parts]) for (const run of runs(text)) if (printed.has(run)) say(q, `copied from a past paper: "${run}"`);
}

for (const [name, list] of [["AKU-EB's own", questions.filter((q) => q.board)], ["Slate's own", questions.filter((q) => !q.board)]] as const) {
  const mcqs = list.filter((q) => q.type === "mcq");
  const at = (letter: string) => mcqs.filter((q) => q.correct === letter).length;
  const longest = mcqs.filter((q) => {
    const lengths = q.options.map((o) => o.text.length);
    const right = lengths["ABCD".indexOf(q.correct)]!;
    return lengths.filter((n) => n >= right).length === 1;
  }).length;
  console.log(`${name}: ${mcqs.length} MCQs and ${list.length - mcqs.length} written. Right answers: ${["A", "B", "C", "D"].map((l) => `${l} ${at(l)}`).join(", ")}. Longest option is right in ${longest}.`);
  if (name === "Slate's own" && mcqs.length > 20) {
    if (longest / mcqs.length > 0.3) problems.push(`${name}: the longest option is right in ${longest} of ${mcqs.length}`);
    for (const l of ["A", "B", "C", "D"]) if (at(l) / mcqs.length > 0.35 || at(l) / mcqs.length < 0.15) problems.push(`${name}: ${l} is right in ${at(l)} of ${mcqs.length}`);
  }
}
if (papers.length === 0) problems.push(`No past-paper text in ${texts}, so nothing was checked for copied words`);
console.log(papers.length ? `Compared with ${papers.length} past papers.` : "");
console.log(problems.length ? problems.join("\n") : "Nothing to look at.");
if (problems.length) process.exitCode = 1;
