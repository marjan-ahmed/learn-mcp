// npm run ingest -- --level <ssc|hssc> --subject <name> --grade <9-12> --step <step>
//
// An offline script, not an MCP tool. It writes content as the database owner.
//
//   syllabus          topics, SLOs, sources, paper pattern, pacing
//   ocr               uploads each book to the private R2 bucket, reads each page
//                     into content/<level>/<subject>/ocr/<book>/pNNN.md, then STOPS
//                     so you can correct the pages by hand
//   passages          splits your corrected pages by the book's headings, embeds
//                     them and saves them
//   official          loads AKU-EB's own wording of each SLO from content/.../syllabus/official-<grade>.json, a
//                     git-ignored file of {"<code>": "<text>"}. Every code must already exist. Nothing here is committed
//   trends            loads which ideas the board has asked, from trends-<grade>.json
//   questions         loads the questions in content/.../questions/*.json. AKU-EB's own
//                     are left out unless you say --board-ok "<on what basis>" --by <your name>.
//                     --only <file.json> loads one file and leaves the others' questions alone
//   structures        loads the molecules the SLO cards draw, from structures-<grade>.json
//   approve-questions lists the questions with their answers; --approve <id> or --reject <id>, or --approve all, with --by <your name>
//   codemap           proposes old-syllabus code -> new code matches
//   approve-codemap   lists the proposals; --approve <old>=<new> or --reject <old>=<new>, with --by <your name>
//
// For ocr: --book <slug> for one book, --pages 3-7 to try a few pages first,
// --force to read pages again (this overwrites your corrections).
// For passages: a passage whose text is unchanged keeps its row. A changed one is
// replaced, and the SLOs it was approved for go back to proposed. After small
// corrections to a page, --keep-approvals moves them to the new passage instead.
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import pg from "pg";
import { PDFDocument } from "pdf-lib";
import { embedTexts, ensureBucket, ocrPage, uploadPdf, BUCKET } from "./cloud.ts";
import { loadSubject, OldSloFile, readJson } from "./config.ts";
import { savePassages } from "./passages.ts";
import { loadQuestions, loadTrends, reviewQuestions } from "./questions.ts";
import { loadStructures } from "./structures.ts";
import { loadOfficial, loadSyllabus } from "./syllabus.ts";
import { cleanPage, nameChapters, repeatedEdges, splitIntoPassages } from "./text.ts";

const root = join(import.meta.dirname, "..", "..");
const { values: args } = parseArgs({
  options: {
    level: { type: "string" },
    subject: { type: "string" },
    grade: { type: "string" },
    step: { type: "string" },
    book: { type: "string" },
    pages: { type: "string" },
    force: { type: "boolean", default: false },
    approve: { type: "string", multiple: true },
    reject: { type: "string", multiple: true },
    by: { type: "string" },
    "board-ok": { type: "string" },
    only: { type: "string" },
    "keep-approvals": { type: "boolean", default: false },
  },
});

const STEPS = ["syllabus", "official", "ocr", "passages", "trends", "questions", "approve-questions", "structures", "codemap", "approve-codemap"];
const level = args.level ?? "";
const subject = args.subject ?? "";
const grade = Number(args.grade);
const step = args.step ?? "";
if (!level || !subject || !grade || !STEPS.includes(step)) {
  console.error(`Usage: npm run ingest -- --level <ssc|hssc> --subject <name> --grade <9-12> --step <${STEPS.join("|")}>`);
  process.exit(1);
}
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set. It is the owner's connection string in .env.migrations.");

const { dir, grade: config } = await loadSubject(root, level, subject, grade);
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
db.on("error", (err) => console.error("connection error:", err.message));
await db.connect();

const books = () => {
  const all = config.sources.filter((s) => s.kind === "book" && s.file && (!args.book || s.slug === args.book));
  if (all.length === 0) throw new Error("No book in subject.json matches.");
  return all;
};

async function sourceId(slug: string): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    "SELECT source_id AS id FROM sources JOIN subjects USING (subject_id) WHERE level_code = $1 AND subjects.slug = $2 AND sources.slug = $3",
    [level, subject, slug],
  );
  if (!rows[0]) throw new Error(`Run --step syllabus first: the source ${slug} isn't in the database.`);
  return rows[0].id;
}

async function ocr(): Promise<void> {
  const present = books().filter((s) => {
    const there = existsSync(join(dir, s.file!));
    if (!there) console.log(`skipped ${s.slug}: put its PDF at content/${level}/${subject}/${s.file}`);
    return there;
  });
  if (present.length === 0) return;
  await ensureBucket();
  for (const source of present) {
    const file = join(dir, source.file!);
    const key = `${level}/${subject}/${source.slug}.pdf`;
    const id = await sourceId(source.slug);
    await uploadPdf(key, file);
    await db.query("UPDATE sources SET r2_key = $1 WHERE source_id = $2", [`${BUCKET}/${key}`, id]);
    console.log(`uploaded ${source.slug}`);

    const pdf = await PDFDocument.load(await readFile(file), { ignoreEncryption: true });
    const [from, to = from] = (args.pages ?? `1-${pdf.getPageCount()}`).split("-").map(Number) as [number, number?];
    const out = join(dir, "ocr", source.slug);
    await mkdir(out, { recursive: true });
    const fresh: string[] = [];
    const refused: number[] = [];
    for (let page = Math.max(1, from); page <= Math.min(pdf.getPageCount(), to); page++) {
      const path = join(out, `p${String(page).padStart(3, "0")}.md`);
      // A page already there may hold your corrections.
      if (existsSync(path) && !args.force) continue;
      const one = await PDFDocument.create();
      const [copied] = await one.copyPages(pdf, [page - 1]);
      one.addPage(copied!);
      let text: string;
      try {
        text = await ocrPage(await one.save());
      } catch (err) {
        // The model may decline to copy out a published page. That stands: the
        // page is listed for you, and the rest of the book is still read.
        if (!(err instanceof Error) || !err.message.includes("RECITATION")) throw err;
        refused.push(page);
        console.log(`${source.slug} page ${page} refused (RECITATION)`);
        continue;
      }
      await writeFile(path, cleanPage(text, source), "utf8");
      fresh.push(path);
      console.log(`${source.slug} page ${page}`);
    }
    // Headers the model let through show themselves by repeating.
    const texts = await Promise.all(fresh.map((p) => readFile(p, "utf8")));
    const repeated = repeatedEdges(texts);
    if (repeated.length > 0) {
      await Promise.all(fresh.map((p, i) => writeFile(p, cleanPage(texts[i]!, { watermarks: [], running_headers: repeated }), "utf8")));
      console.log(`removed repeated lines: ${repeated.join(" | ")}`);
    }
    if (refused.length > 0) console.log(`${source.slug}: ${refused.length} pages not read (refused): ${refused.join(", ")}`);
  }
  console.log(`\nStopped after OCR. Correct the pages in content/${level}/${subject}/ocr/, then run --step passages.`);
}

async function passages(): Promise<void> {
  for (const source of books()) {
    const folder = join(dir, "ocr", source.slug);
    if (!existsSync(folder)) {
      console.log(`skipped ${source.slug}: no OCR pages yet`);
      continue;
    }
    const files = (await readdir(folder)).filter((f) => /^p\d{3,4}\.md$/.test(f)).sort();
    const pages = await Promise.all(files.map(async (f) => ({ page: Number(f.slice(1, -3)), text: await readFile(join(folder, f), "utf8") })));
    const list = nameChapters(splitIntoPassages(pages), source.chapters);
    console.log(await savePassages(db, await sourceId(source.slug), list, args["keep-approvals"]));
    console.log(`${source.slug}: ${list.length} passages from ${pages.length} pages`);
  }
}

// This grade's SLOs, with their database IDs.
const currentSlos = () =>
  db.query<{ slo_id: number; code: string; text: string; depth_note: string | null }>(
    `SELECT s.slo_id, s.code, s.text, s.depth_note FROM slos s JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id)
       JOIN subjects su USING (subject_id) WHERE su.level_code = $1 AND su.slug = $2 AND t.grade = $3 ORDER BY s.code`,
    [level, subject, grade],
  );

async function codemap(): Promise<void> {
  const oldFiles = (await readdir(join(dir, "syllabus"))).filter((f) => new RegExp(`^slos-${grade}-\\d{4}\\.json$`).test(f));
  if (oldFiles.length === 0) {
    console.log(`No old syllabus yet. Put its SLOs in content/${level}/${subject}/syllabus/slos-${grade}-2022.json as {"syllabus":"2022","slos":[{"code":"...","text":"..."}]}.`);
    return;
  }
  const { rows: now } = await currentSlos();
  const nowVectors = await embedTexts(now.map((s) => `${s.text} ${s.depth_note ?? ""}`));
  for (const file of oldFiles) {
    const old = await readJson(join(dir, "syllabus", file), OldSloFile);
    const oldVectors = await embedTexts(old.slos.map((s) => s.text));
    let proposed = 0;
    for (const [i, slo] of old.slos.entries()) {
      // bge-m3 vectors have unit length, so the dot product is the cosine.
      const scores = nowVectors.map((v, j) => ({ slo: now[j]!, score: v.reduce((sum, x, k) => sum + x * oldVectors[i]![k]!, 0) })).sort((a, b) => b.score - a.score);
      const best = scores[0];
      // Below this the old SLO probably isn't in the loaded topics at all.
      if (!best || best.score < 0.6) continue;
      for (const match of scores.filter((s) => s.score >= best.score - 0.02).slice(0, 3)) {
        const done = await db.query(
          `INSERT INTO slo_code_map (old_syllabus, old_code, slo_id, similarity) VALUES ($1, $2, $3, $4)
           ON CONFLICT (old_syllabus, old_code, slo_id) DO UPDATE SET similarity = excluded.similarity WHERE slo_code_map.status = 'proposed'`,
          [old.syllabus, slo.code, match.slo.slo_id, Math.min(1, match.score)],
        );
        proposed += done.rowCount ?? 0;
      }
    }
    console.log(`${file}: ${proposed} proposed matches for you to approve.`);
  }
}

async function approveCodemap(): Promise<void> {
  const { rows: now } = await currentSlos();
  const ids = new Map(now.map((s) => [s.code, s.slo_id]));
  const decisions = [...(args.approve ?? []).map((v) => [v, "approved"]), ...(args.reject ?? []).map((v) => [v, "rejected"])] as [string, string][];
  if (decisions.length > 0 && !args.by) throw new Error("Say who is deciding: --by <your name>.");
  for (const [pair, status] of decisions) {
    const [oldCode, newCode] = pair.split("=");
    const done = await db.query("UPDATE slo_code_map SET status = $1, decided_by = $2, decided_at = now() WHERE old_code = $3 AND slo_id = $4", [status, args.by, oldCode, ids.get(newCode ?? "") ?? 0]);
    console.log(done.rowCount ? `${status}: ${pair}` : `no such proposal: ${pair}`);
  }
  const { rows } = await db.query(
    "SELECT old_syllabus, old_code, code AS new_code, round(similarity::numeric, 2) AS similarity, status FROM slo_code_map JOIN slos USING (slo_id) WHERE slo_id = ANY ($1::int[]) ORDER BY old_code, similarity DESC",
    [now.map((s) => s.slo_id)],
  );
  if (rows.length === 0) console.log("Nothing proposed yet.");
  else console.table(rows);
}

try {
  if (step === "syllabus") console.log(await loadSyllabus(db, root, level, subject, grade));
  else if (step === "official") console.log(await loadOfficial(db, root, level, subject, grade));
  else if (step === "ocr") await ocr();
  else if (step === "passages") await passages();
  else if (step === "trends") console.log(await loadTrends(db, root, level, subject, grade));
  else if (step === "questions") {
    const basis = args["board-ok"];
    if (basis && !args.by) throw new Error("Say who is deciding: --by <your name>.");
    console.log(await loadQuestions(db, root, level, subject, grade, { only: args.only, boardOk: basis && args.by ? { basis, by: args.by } : undefined }));
  }
  else if (step === "structures") console.log(await loadStructures(db, root, level, subject, grade));
  else if (step === "approve-questions") console.log(await reviewQuestions(db, { level, subject, grade }, { approve: args.approve ?? [], reject: args.reject ?? [], by: args.by }));
  else if (step === "codemap") await codemap();
  else await approveCodemap();
} finally {
  await db.end();
}
