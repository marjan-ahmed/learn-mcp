// npm run content:add:production
//
// Adds one subject's newer content to a database that already has students:
// syllabus, sources, passages, map, flags and packets. scripts/copy-content.ts only
// fills an empty one.
//
//   node scripts/add-content.ts <source env file> <target env file> [subject] [--save]
//
// Without --save it does everything, checks it, and takes it back.
//
// - SLOs are matched by code and keep their IDs, so saved marks still belong to
//   the right SLO. One that is missing from the source stops the run.
// - Questions are not touched. Their citations follow the passages.
// - It is one transaction: students see the old content until all of it is there.
import { readFileSync } from "node:fs";
import { parseArgs, parseEnv } from "node:util";
import pg from "pg";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { save: { type: "boolean", default: false } } });
const [sourceFile, targetFile, subject = "chemistry"] = positionals;
if (!sourceFile || !targetFile) throw new Error("Name the source's file and the target's file.");

const connect = async (file: string) => {
  const url = parseEnv(readFileSync(file, "utf8")).DATABASE_URL;
  if (!url) throw new Error(`${file} has no DATABASE_URL.`);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return { client, host: new URL(url).hostname };
};
const from = await connect(sourceFile);
const to = await connect(targetFile);

// biome-ignore lint: rows of many tables, read and written by column name.
type Row = Record<string, any>;
const OF_SLO = "JOIN slos o USING (slo_id) JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id) WHERE su.slug = $1";
const OF_SOURCE = "JOIN sources s USING (source_id) JOIN subjects su USING (subject_id) WHERE su.slug = $1";
const all = async (c: pg.Client, sql: string): Promise<Row[]> => (await c.query(sql, sql.includes("$1") ? [subject] : [])).rows;

// Many rows in one statement. Values arrive as JSON, so types come from the table.
async function insert(table: string, columns: string[], rows: Row[], returning = ""): Promise<Row[]> {
  const out: Row[] = [];
  for (let i = 0; i < rows.length; i += 50) {
    const cols = columns.join(", ");
    out.push(...(await to.client.query(`INSERT INTO ${table} (${cols}) SELECT ${cols} FROM json_populate_recordset(NULL::${table}, $1::json) ${returning && `RETURNING ${returning}`}`, [JSON.stringify(rows.slice(i, i + 50))])).rows);
  }
  return out;
}

// Everything a student can meet, with names in place of IDs, to compare the two sides.
const VIEWS: Record<string, string> = {
  subject: "SELECT name, config FROM subjects WHERE slug = $1",
  topics: "SELECT t.grade, t.number, t.title, t.free FROM topics t JOIN subjects su USING (subject_id) WHERE su.slug = $1",
  slos: `SELECT t.grade, t.number AS topic, t2.number AS subtopic, t2.title, x.code, x.text, x.command_word, x.level, x.depth_note, x.examined FROM slos x JOIN subtopics t2 USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id) WHERE su.slug = $1`,
  sources: "SELECT s.slug, s.title, s.publisher, s.edition, s.kind, s.aku_rank, (SELECT array_agg(grade ORDER BY grade) FROM source_grades g WHERE g.source_id = s.source_id) AS grades FROM sources s JOIN subjects su USING (subject_id) WHERE su.slug = $1",
  passages: `SELECT s.slug, p.ordinal, p.chapter, p.section, p.page_from, p.page_to, p.tokens, md5(p.text) AS text FROM passages p ${OF_SOURCE}`,
  map: `SELECT o.code, s.slug, m.coverage, m.rank, m.status, m.note, m.decided_by FROM slo_sources m JOIN sources s USING (source_id) JOIN slos o USING (slo_id) JOIN subjects su USING (subject_id) WHERE su.slug = $1`,
  mapped_passages: `SELECT o.code, s.slug, p.ordinal, x.coverage, x.reason, x.score FROM slo_source_passages x JOIN slos o USING (slo_id) JOIN passages p USING (passage_id) JOIN sources s ON s.source_id = p.source_id JOIN subjects su USING (subject_id) WHERE su.slug = $1`,
  flags: `SELECT o.code, f.kind, f.note, s.slug FROM book_flags f JOIN slos o USING (slo_id) JOIN sources s USING (source_id) JOIN subjects su USING (subject_id) WHERE su.slug = $1`,
  packets: `SELECT o.code, k.coverage, k.body, k.tokens FROM slo_packets k ${OF_SLO}`,
  citations: `SELECT c.mark_point_id, s.slug, p.ordinal FROM mark_point_citations c JOIN passages p USING (passage_id) ${OF_SOURCE}`,
};
const QUESTIONS = `SELECT q.*, o.code, (SELECT json_agg(m ORDER BY m.mark_point_id) FROM mark_points m WHERE m.question_id = q.question_id) AS points FROM questions q ${OF_SLO} ORDER BY q.question_id`;
const lines = async (c: pg.Client, sql: string) => (await all(c, sql)).map((r) => JSON.stringify(r)).sort();
const same = (a: string[], b: string[]) => a.length === b.length && a.every((line, i) => line === b[i]);

// Rows that belong to students: none may change.
const THEIRS = "SELECT table_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'org_id' AND table_name NOT IN (SELECT table_name FROM information_schema.views WHERE table_schema = 'public') ORDER BY 1";
const students = async () => {
  const out: Row = {};
  // Counters and the log move while students work, so they are left out.
  for (const { name } of await all(to.client, THEIRS)) if (!/usage|audit|confirm|checks/.test(name)) out[name] = (await all(to.client, `SELECT md5(coalesce(string_agg(x::text, '' ORDER BY x::text), '')) AS sum, count(*)::int AS rows FROM ${name} x`))[0];
  return out;
};

try {
  if (from.host === to.host) throw new Error("The source and the target are the same branch.");
  await from.client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  // Read before the target's transaction opens: embeddings are large, and slow on a
  // home connection. Only passages the target doesn't hold need theirs.
  const COLUMNS = ["source_id", "ordinal", "chapter", "section", "page_from", "page_to", "text", "tokens", "embedding", "embedding_model"];
  const PASSAGES = `SELECT p.passage_id, s.slug, ${COLUMNS.filter((c) => c !== "embedding").map((c) => `p.${c}`).join(", ")} FROM passages p ${OF_SOURCE} ORDER BY p.passage_id`;
  const theirs = await all(from.client, PASSAGES);
  const words = (p: Row) => `${p.slug}\n${p.text}`;
  const held = new Set((await all(to.client, PASSAGES)).map(words));
  const missing = theirs.filter((p) => !held.has(words(p))).map((p) => p.passage_id as number);
  const embedding = new Map<number, string>();
  for (let i = 0; i < missing.length; i += 40)
    for (const r of (await from.client.query("SELECT passage_id, embedding::text FROM passages WHERE passage_id = ANY ($1::int[])", [missing.slice(i, i + 40)])).rows) embedding.set(r.passage_id, r.embedding);
  console.log(`${missing.length} of ${theirs.length} passages are new to the target`);

  await to.client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  const files = "SELECT filename, sha256 FROM schema_migrations ORDER BY 1";
  if (!same(await lines(from.client, files), await lines(to.client, files))) throw new Error("The two databases don't have the same migrations. Run them on the target first.");
  const questions = await lines(to.client, QUESTIONS);
  if (!same(await lines(from.client, QUESTIONS), questions)) throw new Error("The questions differ. This script doesn't copy questions.");
  const before = await students();

  const [head] = await all(from.client, "SELECT name, config FROM subjects WHERE slug = $1");
  const [there] = await all(to.client, "SELECT subject_id FROM subjects WHERE slug = $1");
  if (!head || !there) throw new Error(`Both databases need the subject ${subject}.`);
  const subject_id = there.subject_id as number;
  await to.client.query("UPDATE subjects SET name = $2, config = $3 WHERE subject_id = $1", [subject_id, head.name, JSON.stringify(head.config)]);

  // Syllabus. Every row is matched by its number or code, so nothing is replaced.
  const slo = new Map<number, number>(); // source's ID -> target's ID
  const SLOS = "SELECT o.*, st.number AS subtopic, st.title AS subtopic_title, t.grade, t.number AS topic, t.title AS topic_title, t.free FROM slos o JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id) WHERE su.slug = $1 ORDER BY o.slo_id";
  const wanted = await all(from.client, SLOS);
  const key = (r: Row) => `${r.grade}/${r.topic}/${r.subtopic}/${r.code}`;
  const lost = (await all(to.client, SLOS)).filter((r) => !wanted.some((w) => key(w) === key(r)));
  if (lost.length > 0) throw new Error(`These SLOs aren't in the source: ${lost.map((r) => r.code).join(", ")}`);
  // One statement for each table: a row at a time takes minutes over the network.
  const write = async (sql: string, rows: Row[]) => (await to.client.query(sql, [subject_id, JSON.stringify(rows)])).rows as Row[];
  await write(
    `INSERT INTO topics (subject_id, grade, number, title, free)
     SELECT DISTINCT $1::int, grade, topic, topic_title, free FROM json_to_recordset($2) AS r(grade smallint, topic smallint, topic_title text, free boolean)
     ON CONFLICT (subject_id, grade, number) DO UPDATE SET title = excluded.title, free = excluded.free`,
    wanted,
  );
  await write(
    `INSERT INTO subtopics (topic_id, number, title)
     SELECT DISTINCT t.topic_id, r.subtopic, r.subtopic_title FROM json_to_recordset($2) AS r(grade smallint, topic smallint, subtopic smallint, subtopic_title text)
       JOIN topics t ON t.subject_id = $1 AND t.grade = r.grade AND t.number = r.topic
     ON CONFLICT (topic_id, number) DO UPDATE SET title = excluded.title`,
    wanted,
  );
  await write(
    `INSERT INTO slos (subtopic_id, code, text, command_word, level, depth_note, examined)
     SELECT st.subtopic_id, r.code, r.text, r.command_word, r.level, r.depth_note, r.examined
       FROM json_to_recordset($2) AS r(slo_id int, grade smallint, topic smallint, subtopic smallint, code text, text text, command_word text, level text, depth_note text, examined boolean)
       JOIN topics t ON t.subject_id = $1 AND t.grade = r.grade AND t.number = r.topic
       JOIN subtopics st ON st.topic_id = t.topic_id AND st.number = r.subtopic
      ORDER BY r.slo_id
     ON CONFLICT (subtopic_id, code) DO UPDATE SET text = excluded.text, command_word = excluded.command_word, level = excluded.level, depth_note = excluded.depth_note, examined = excluded.examined`,
    wanted,
  );
  const placed = new Map((await all(to.client, SLOS)).map((r) => [key(r), r.slo_id as number]));
  for (const r of wanted) slo.set(r.slo_id, placed.get(key(r))!);

  // Sources and their passages. A passage with the same words keeps its row.
  const source = new Map<number, number>();
  const passage = new Map<number, number>();
  const ours = Map.groupBy(await all(to.client, PASSAGES), words);
  const cites = await all(from.client, `SELECT c.mark_point_id, c.passage_id FROM mark_point_citations c JOIN passages p USING (passage_id) ${OF_SOURCE}`);
  // The map is written again below, from the source's.
  for (const table of ["slo_sources", "book_flags"]) await to.client.query(`DELETE FROM ${table} WHERE slo_id = ANY ($1::int[])`, [[...slo.values()]]);
  for (const s of await all(from.client, "SELECT s.* FROM sources s JOIN subjects su USING (subject_id) WHERE su.slug = $1 ORDER BY s.source_id")) {
    const { rows } = await to.client.query(
      `INSERT INTO sources (subject_id, slug, title, publisher, edition, kind, aku_rank, r2_key) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (subject_id, slug) DO UPDATE SET title = excluded.title, publisher = excluded.publisher, edition = excluded.edition, kind = excluded.kind, aku_rank = excluded.aku_rank, r2_key = excluded.r2_key RETURNING source_id`,
      [subject_id, s.slug, s.title, s.publisher, s.edition, s.kind, s.aku_rank, s.r2_key],
    );
    const id = rows[0].source_id as number;
    source.set(s.source_id, id);
    await to.client.query("DELETE FROM source_grades WHERE source_id = $1", [id]);
    await insert("source_grades", ["source_id", "grade"], (await from.client.query("SELECT grade FROM source_grades WHERE source_id = $1", [s.source_id])).rows.map((g) => ({ source_id: id, grade: g.grade })));

    const list = theirs.filter((p) => p.source_id === s.source_id);
    const kept = list.map((p) => ours.get(words(p))?.shift());
    // Out of the way first: a place in the book is unique.
    await to.client.query("UPDATE passages SET ordinal = ordinal + 100000 WHERE source_id = $1", [id]);
    await to.client.query("DELETE FROM passages WHERE source_id = $1 AND passage_id <> ALL ($2::int[])", [id, kept.flatMap((k) => (k ? [k.passage_id] : []))]);
    const moves = list.flatMap((p, i) => (kept[i] ? [{ ...p, passage_id: kept[i].passage_id }] : []));
    await to.client.query(
      `UPDATE passages p SET ordinal = r.ordinal, chapter = r.chapter, section = r.section, page_from = r.page_from, page_to = r.page_to
         FROM json_to_recordset($1) AS r(passage_id int, ordinal int, chapter text, section text, page_from smallint, page_to smallint) WHERE p.passage_id = r.passage_id`,
      [JSON.stringify(moves.map((p: Row) => ({ ...p, text: undefined })))],
    );
    for (const [i, p] of list.entries()) if (kept[i]) passage.set(p.passage_id, kept[i].passage_id);
    const fresh = list.filter((_, i) => !kept[i]);
    const added = new Map((await insert("passages", COLUMNS, fresh.map((p) => ({ ...p, source_id: id, embedding: embedding.get(p.passage_id) })), "ordinal, passage_id")).map((r) => [r.ordinal, r.passage_id]));
    for (const p of fresh) passage.set(p.passage_id, added.get(p.ordinal));
    console.log(`${s.slug}: ${list.length - fresh.length} passages kept, ${fresh.length} added`);
  }

  const place = (r: Row): Row => ({ ...r, slo_id: slo.get(r.slo_id), source_id: source.get(r.source_id), ...(r.passage_id && { passage_id: passage.get(r.passage_id) }), ...(r.other_source_id && { other_source_id: source.get(r.other_source_id) }) });
  const copy = async (table: string, columns: string[]) => insert(table, columns, (await all(from.client, `SELECT x.* FROM ${table} x ${OF_SLO}`)).map(place));
  await copy("slo_sources", ["slo_id", "source_id", "coverage", "rank", "status", "note", "decided_by", "decided_at"]);
  await copy("slo_source_passages", ["slo_id", "source_id", "passage_id", "coverage", "reason", "score"]);
  await copy("book_flags", ["slo_id", "kind", "source_id", "other_source_id", "note", "created_by", "created_at", "resolved_at"]);
  await to.client.query(`DELETE FROM mark_point_citations WHERE mark_point_id = ANY ($1::int[])`, [cites.map((c) => c.mark_point_id)]);
  await insert("mark_point_citations", ["mark_point_id", "passage_id"], cites.map((c) => ({ ...c, passage_id: passage.get(c.passage_id) })));
  // Last: a change to the map drops the packet built from it.
  await to.client.query("DELETE FROM slo_packets WHERE slo_id = ANY ($1::int[])", [[...slo.values()]]);
  await copy("slo_packets", ["slo_id", "coverage", "body", "tokens", "built_at"]);

  for (const [what, sql] of Object.entries(VIEWS)) {
    const [a, b] = [await lines(from.client, sql), await lines(to.client, sql)];
    if (!same(a, b)) throw new Error(`${what}: the target isn't the same as the source (${a.length} and ${b.length} rows).`);
    console.log(`same ${what}: ${b.length}`);
  }
  if (!same(await lines(to.client, QUESTIONS), questions)) throw new Error("A question changed.");
  const after = await students();
  if (JSON.stringify(after) !== JSON.stringify(before)) throw new Error("A student's row changed.");
  console.log("students' rows unchanged:", Object.entries(before).map(([t, r]) => `${t} ${r.rows}`).join(", "));
  await to.client.query(values.save ? "COMMIT" : "ROLLBACK");
  console.log(values.save ? `Added ${subject}.` : "Trial only: nothing was saved. Add --save to keep it.");
} catch (err) {
  await to.client.query("ROLLBACK").catch(() => {});
  throw err;
} finally {
  await Promise.all([from.client.end(), to.client.end()]);
}
