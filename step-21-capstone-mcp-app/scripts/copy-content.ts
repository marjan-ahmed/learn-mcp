// npm run content:copy:production
//
// Copies one subject's reviewed content (syllabus, passages, map, packets,
// questions) from the dev branch into an EMPTY branch. No student row is ever
// read. Everything runs in one transaction, so a failure leaves nothing behind.
//
//   SOURCE  DATABASE_URL in .env.migrations
//   TARGET  DATABASE_URL in the file named first, e.g. .env.migrations.production
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import pg from "pg";

const [targetFile, subject = "chemistry"] = process.argv.slice(2);
if (!targetFile) throw new Error("Name the target's file, such as .env.migrations.production.");

// Parents first. Tables with an org_id are left out on purpose.
const TABLES = [
  "levels", "subjects", "topics", "subtopics", "slos", "slo_code_map", "pacing", "slo_structures",
  "sources", "source_grades", "passages", "slo_sources", "slo_source_passages", "book_flags",
  "exam_ideas", "exam_idea_papers", "exam_idea_slos", "questions", "question_options", "question_parts", "mark_groups", "mark_points", "mark_point_citations",
  "paper_blueprints", "blueprint_sections", "blueprint_section_topics",
  // Last: a change to the map drops the packet built from it.
  "slo_packets",
];

const connect = async (file: string) => {
  const url = parseEnv(readFileSync(file, "utf8")).DATABASE_URL;
  if (!url) throw new Error(`${file} has no DATABASE_URL.`);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return { client, host: new URL(url).hostname };
};

const from = await connect(".env.migrations");
const to = await connect(targetFile);
try {
  if (from.host === to.host) throw new Error("The source and the target are the same branch.");
  if ((await to.client.query("SELECT 1 FROM subjects LIMIT 1")).rowCount) throw new Error("The target already has content. This script only fills an empty branch.");

  await from.client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await to.client.query("BEGIN");
  for (const table of TABLES) {
    const { rows: columns } = await from.client.query<{ name: string; identity: boolean }>(
      "SELECT column_name AS name, is_identity = 'YES' AS identity FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position",
      [table],
    );
    if (columns.some((c) => c.name === "org_id" || c.name === "user_id")) throw new Error(`${table} holds students' rows.`);
    const cols = columns.map((c) => c.name).join(", ");
    const rows = (await from.client.query<{ rows: string | null }>(`SELECT json_agg(t)::text AS rows FROM (SELECT ${cols} FROM ${table}) t`)).rows[0]!.rows ?? "[]";
    await to.client.query(
      `INSERT INTO ${table} (${cols}) OVERRIDING SYSTEM VALUE SELECT ${cols} FROM json_populate_recordset(NULL::${table}, $1::json)${table === "levels" ? " ON CONFLICT DO NOTHING" : ""}`,
      [rows],
    );
    if (table === "mark_point_citations") {
      // Adding options and points took the approvals back, so put them on again.
      await to.client.query(
        `UPDATE questions q SET status = s.status, decided_by = s.decided_by, decided_at = s.decided_at
           FROM json_populate_recordset(NULL::questions, $1::json) s WHERE s.question_id = q.question_id`,
        [(await from.client.query<{ rows: string }>("SELECT json_agg(q)::text AS rows FROM questions q")).rows[0]!.rows ?? "[]"],
      );
    }
    const id = columns.find((c) => c.identity)?.name;
    if (id) await to.client.query(`SELECT setval(pg_get_serial_sequence('${table}', '${id}'), GREATEST((SELECT max(${id}) FROM ${table}), 1))`);
  }
  // Other subjects, such as the tests' made-up one, go with everything under them.
  await to.client.query("DELETE FROM subjects WHERE slug <> $1", [subject]);
  // The board's own questions stay on the test copy (0013_specimen.sql).
  await to.client.query("DELETE FROM questions WHERE origin = 'board'");

  // Every row that arrived must be the same as the row it came from.
  for (const table of TABLES) {
    const all = async (c: pg.Client) => (await c.query<{ row: string }>(`SELECT md5((to_jsonb(t) - 'built_at')::text) AS row FROM ${table} t`)).rows.map((r) => r.row);
    const [source, target] = [new Set(await all(from.client)), await all(to.client)];
    const odd = target.filter((r) => !source.has(r)).length;
    if (odd) throw new Error(`${table}: ${odd} rows differ from the source.`);
    console.log(`${table}: ${target.length}`);
  }
  const COUNTS = `SELECT (SELECT count(*) FROM slo_packets JOIN slos USING (slo_id) JOIN subtopics USING (subtopic_id) JOIN topics USING (topic_id) JOIN subjects s USING (subject_id) WHERE s.slug = $1) AS packets,
    (SELECT count(*) FROM questions q JOIN slos USING (slo_id) JOIN subtopics USING (subtopic_id) JOIN topics USING (topic_id) JOIN subjects s USING (subject_id) WHERE s.slug = $1 AND q.status = 'approved' AND q.origin = 'slate') AS approved,
    (SELECT count(*) FROM passages JOIN sources USING (source_id) JOIN subjects s USING (subject_id) WHERE s.slug = $1) AS passages`;
  const [a, b] = [(await from.client.query(COUNTS, [subject])).rows[0], (await to.client.query(COUNTS, [subject])).rows[0]];
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`The counts differ: ${JSON.stringify(a)} and ${JSON.stringify(b)}.`);
  await to.client.query("COMMIT");
  console.log(`Copied ${subject}: ${JSON.stringify(b)}. No student rows were read.`);
} catch (err) {
  await to.client.query("ROLLBACK").catch(() => {});
  throw err;
} finally {
  await Promise.all([from.client.end(), to.client.end()]);
}
