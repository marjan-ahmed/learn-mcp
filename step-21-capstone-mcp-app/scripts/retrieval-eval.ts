// The citation eval: evals/retrieval.json has two questions for each SLO and
// the pages an answer should cite.
//
//   npm run eval:set        the set against evals/packet-pages.json (page numbers
//                           only, no book text). Needs no database and no key.
//   npm run eval:answers    a model answers every question from its SLO's packet,
//                           with the server's own instructions and the words
//                           explain_slo returns. Fails when a point has no citation
//                           or cites a page outside the packet. Needs DATABASE_URL
//                           and GEMINI_API_KEY. EVAL_MODEL picks another model.
//   npm run eval:retrieval  search_books' own query, with real embeddings. Needs
//                           DATABASE_URL and a signed-in cf CLI.
//
// After a packet changes, `npm run eval:answers -- --save-pages` writes
// evals/packet-pages.json again. A stale file fails the answers eval.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import pg from "pg";
import { EMBED_MODEL } from "../src/embed.ts";
import { INSTRUCTIONS } from "../src/instructions.ts";
import { findSlo, packetText } from "../src/packet.ts";
import { minSimilarity, nearestPassages } from "../src/search.ts";
import { pageRange, problems, setProblems, type Cited, type EvalSet, type Point } from "./eval-rules.ts";
import { embedTexts, runModel } from "./ingest/cloud.ts";

const { values: args } = parseArgs({ options: { part: { type: "string" }, "save-pages": { type: "boolean", default: false } } });
const folder = join(import.meta.dirname, "..", "evals");
const pagesFile = join(folder, "packet-pages.json");
const set = JSON.parse(await readFile(join(folder, "retrieval.json"), "utf8")) as EvalSet;
let failed = 0;
const fail = (line: string) => {
  failed++;
  console.log(`FAIL ${line}`);
};

async function connect(): Promise<pg.Client> {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set. It is in .env.migrations.");
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  db.on("error", (err) => console.error("connection error:", err.message));
  await db.connect();
  return db;
}

async function checkSet(): Promise<void> {
  const packets = JSON.parse(await readFile(pagesFile, "utf8")) as Record<string, Cited[]>;
  for (const p of setProblems(set, packets)) fail(p);
  console.log(`${set.questions.length} questions over ${Object.keys(packets).length} SLOs.`);
}

async function answers(): Promise<void> {
  const db = await connect();
  const packets: Record<string, { cited: Cited[]; text: string }> = {};
  for (const slo of new Set(set.questions.map((q) => q.slo))) {
    const row = (await findSlo(db, set.subject, slo, set.level))[0];
    const passages = row?.body?.passages ?? [];
    packets[slo] = { cited: passages.map((p) => ({ book: p.citation.book, ...pageRange(p.citation.pages)! })), text: row ? packetText(row) : "" };
  }
  await db.end();
  const pages = Object.fromEntries(Object.entries(packets).map(([slo, p]) => [slo, p.cited]));
  if (args["save-pages"]) {
    await writeFile(pagesFile, `{\n${Object.entries(pages).map(([slo, c]) => `  ${JSON.stringify(slo)}: ${JSON.stringify(c)}`).join(",\n")}\n}\n`);
    console.log("Wrote evals/packet-pages.json.");
    return checkSet();
  }
  if (JSON.stringify(JSON.parse(await readFile(pagesFile, "utf8"))) !== JSON.stringify(pages)) fail("evals/packet-pages.json is out of date: run npm run eval:answers -- --save-pages");

  const model = process.env.EVAL_MODEL || "gemini-3.5-flash-lite";
  // One call per SLO, with both its questions, so a run is 17 calls.
  const ask = async (slo: string, again = true): Promise<void> => {
    const questions = set.questions.filter((q) => q.slo === slo);
    const reply = await runModel(
      model,
      `${INSTRUCTIONS}\n\nThe student asks about SLO ${slo}. explain_slo returned:\n\n${packets[slo]!.text}\n\n` +
        `Answer each question on its own, in one to four points:\n${questions.map((q, i) => `${i + 1}. ${q.question}`).join("\n")}\n\n` +
        `Reply with JSON only, one entry per question in the same order: {"answers":[{"points":[{"text":"...","book":"the book's title only","pages":"the PDF page or pages, such as 12 or 12-13"}]}]}. ` +
        `Use null for book and pages when a point has no source.`,
      true,
    );
    let answers: { points?: Point[] }[] = [];
    try {
      answers = (JSON.parse(reply.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, "")) as { answers: { points?: Point[] }[] }).answers;
    } catch {
      console.log(`the reply was not JSON: ${reply.slice(0, 200)}`);
    }
    // A reply that skips a question is asked for once more. A missing or wrong
    // citation never is: that is what this measures.
    if (again && questions.some((_, i) => !answers[i]?.points?.length)) {
      console.log(`asking again for ${slo}: a question had no answer: ${reply.slice(0, 600)}`);
      return ask(slo, false);
    }
    for (const [i, q] of questions.entries()) {
      const found = problems(answers[i]?.points ?? [], packets[slo]!.cited, q.cite);
      if (found.length) fail(`${slo} ${q.question}: ${found.join("; ")}`);
      else console.log(`ok   ${slo} ${q.question}`);
    }
  };
  // Spaced out, because the free tier allows about 15 calls a minute.
  await Promise.all(
    Object.keys(packets).map(async (slo, i) => {
      await new Promise((r) => setTimeout(r, i * 4_000));
      await ask(slo);
    }),
  );
  console.log(`${model}: ${set.questions.length} questions answered.`);
}

async function search(): Promise<void> {
  const vectors = await embedTexts([...set.questions.map((q) => q.question), ...set.unanswerable]);
  const db = await connect();
  const threshold = minSimilarity(EMBED_MODEL);
  const scope = { subject: set.subject, level: set.level, grade: set.grade };
  let found = 0;
  for (const [i, q] of set.questions.entries()) {
    const hits = await nearestPassages(db, scope, EMBED_MODEL, vectors[i]!);
    const ok = hits.some((h) => h.similarity >= threshold && q.cite.some((c) => c.book === h.book && c.from <= h.page_to && h.page_from <= c.to));
    if (ok) found++;
    console.log(`${ok ? "ok  " : "MISS"} ${hits[0]?.similarity.toFixed(3)} ${q.question}${ok ? "" : `  got ${hits.map((h) => `${h.book} ${h.page_from}`).join(", ")}`}`);
  }
  for (const [i, question] of set.unanswerable.entries()) {
    const best = (await nearestPassages(db, scope, EMBED_MODEL, vectors[set.questions.length + i]!))[0]?.similarity ?? 0;
    if (best >= threshold) fail(`${best.toFixed(3)} found something for: ${question}`);
    else console.log(`ok   ${best.toFixed(3)} nothing for: ${question}`);
  }
  await db.end();
  console.log(`threshold ${threshold}: found ${found}/${set.questions.length}`);
  if (found < set.questions.length * 0.8) fail("search found fewer than 80% of the expected pages");
}

if (args.part === "answers") await answers();
else if (args.part === "search") await search();
else await checkSet();
if (failed) {
  console.log(`${failed} failed.`);
  process.exitCode = 1;
} else console.log("Passed.");
