// Loads our practice questions. Safe to run again: a question is matched by its
// SLO and its wording, and its options and mark points are replaced.
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type pg from "pg";
import { loadSubject, QuestionsFile, readJson, type Written } from "./config.ts";

type Listed = { id: number; slo: string; type: string; marks: number; status: string; stem: string; answer: string };

// Prints every question with its answer, and records your decisions. Approve one
// only if its answer is right and its wording is our own, never the board's.
export async function reviewQuestions(
  db: pg.Client,
  s: { level: string; subject: string; grade: number },
  d: { approve: string[]; reject: string[]; by?: string | undefined },
): Promise<string> {
  const list = async () =>
    (
      await db.query<Listed>(
        `SELECT q.question_id AS id, o.code AS slo, q.type, q.marks, q.status, q.stem,
                coalesce((SELECT string_agg(p.label || CASE WHEN p.is_key THEN '* ' ELSE '  ' END || p.text, E'\\n     ' ORDER BY p.label) FROM question_options p WHERE p.question_id = q.question_id),
                         (SELECT string_agg('- [' || concat_ws(', ', 'part ' || m.part, m.marks || ' mark(s)', nullif(m.kind, 'point'), 'any ' || g.any_n || ' of ' || m.group_name) || '] ' || m.text
                             || CASE WHEN m.accept <> '{}' THEN E'\\n         accept: ' || array_to_string(m.accept, '; ') ELSE '' END
                             || CASE WHEN m.reject <> '{}' THEN E'\\n         reject: ' || array_to_string(m.reject, '; ') ELSE '' END
                             || CASE WHEN m.needs <> '{}' THEN E'\\n         must say: ' || array_to_string(m.needs, '; ') ELSE '' END, E'\\n     ' ORDER BY m.part, m.position)
                            FROM mark_points m LEFT JOIN mark_groups g USING (question_id, group_name) WHERE m.question_id = q.question_id), '') AS answer
           FROM questions q JOIN slos o USING (slo_id) JOIN subtopics USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id)
          WHERE su.level_code = $1 AND su.slug = $2 AND t.grade = $3
          ORDER BY t.number, o.code, q.question_id`,
        [s.level, s.subject, s.grade],
      )
    ).rows;
  if (d.approve.length + d.reject.length > 0) {
    if (!d.by) throw new Error("Say who is deciding: --by <your name>.");
    const known = (await list()).map((q) => q.id);
    for (const [ids, status] of [[d.approve, "approved"], [d.reject, "rejected"]] as const) {
      const wanted = ids.includes("all") ? known : ids.map(Number);
      const unknown = wanted.filter((id) => !known.includes(id));
      if (unknown.length) throw new Error(`No question ${unknown.join(", ")} in this subject and grade.`);
      await db.query("UPDATE questions SET status = $1, decided_by = $2, decided_at = now() WHERE question_id = ANY ($3::int[])", [status, d.by, wanted]);
    }
  }
  const rows = await list();
  return `${rows.map((q) => `#${q.id} [${q.status}] SLO ${q.slo}, ${q.type.toUpperCase()}, ${q.marks} mark(s): ${q.stem}\n     ${q.answer}`).join("\n")}\n${rows.filter((q) => q.status === "approved").length} of ${rows.length} approved.`;
}

// The passages each point cites. They must be approved for the question's SLO,
// because the model answer may use nothing else.
async function citations(db: pg.Client, slo: number, q: Written): Promise<number[][]> {
  const all: number[][] = [];
  for (const p of q.points) {
      const ids: number[] = [];
      for (const c of p.cite) {
        const { rows } = await db.query<{ id: number }>(
          `SELECT p.passage_id AS id FROM passages p JOIN sources s USING (source_id)
             JOIN slo_source_passages x ON x.passage_id = p.passage_id AND x.slo_id = $1 AND x.coverage <> 'none'
             JOIN slo_sources m ON m.slo_id = x.slo_id AND m.source_id = x.source_id AND m.status = 'approved'
            WHERE s.slug = $2 AND p.page_from || '-' || p.page_to = $3 ORDER BY 1`,
          [slo, c.source, c.pages],
        );
        if (rows.length === 0) throw new Error(`SLO ${q.slo}, "${p.text}": no approved passage of ${c.source} covers pages ${c.pages}.`);
        ids.push(...rows.map((r) => r.id));
      }
      all.push(ids);
  }
  return all;
}

async function saveScheme(db: pg.Client, id: number, q: Written, cited: number[][]): Promise<void> {
  for (const table of ["mark_points", "mark_groups", "question_parts"]) await db.query(`DELETE FROM ${table} WHERE question_id = $1`, [id]);
  await db.query("UPDATE questions SET marks = $2, command_word = $3, own_terms = $4 WHERE question_id = $1", [id, q.marks, q.command_word, q.own_terms]);
  for (const p of q.parts) await db.query("INSERT INTO question_parts (question_id, part, marks, command_word, text) VALUES ($1, $2, $3, $4, $5)", [id, p.part, p.marks, p.command_word, p.text]);
  for (const [name, any] of Object.entries(q.groups)) await db.query("INSERT INTO mark_groups (question_id, group_name, any_n) VALUES ($1, $2, $3)", [id, name, any]);
  const positions = new Map<string | null, number>();
  for (const [i, p] of q.points.entries()) {
    const position = (positions.get(p.part) ?? 0) + 1;
    positions.set(p.part, position);
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO mark_points (question_id, part, position, marks, text, kind, accept, reject, needs, group_name, carries_from)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING mark_point_id AS id`,
      [id, p.part, position, p.marks, p.text, p.kind, p.accept, p.reject, p.needs, p.group, p.carries_from],
    );
    await db.query("INSERT INTO mark_point_citations (mark_point_id, passage_id) SELECT $1, unnest($2::int[])", [rows[0]!.id, cited[i]]);
  }
}

export async function loadQuestions(db: pg.Client, root: string, level: string, subject: string, grade: number): Promise<string> {
  const { dir } = await loadSubject(root, level, subject, grade);
  const folder = join(dir, "questions");
  const files = (await readdir(folder).catch(() => [])).filter((f) => f.endsWith(".json")).sort();
  let loaded = 0;
  await db.query("BEGIN");
  try {
    for (const file of files) {
      for (const q of (await readJson(join(folder, file), QuestionsFile)).questions) {
        const slo = (
          await db.query<{ id: number }>(
            `SELECT o.slo_id AS id FROM slos o JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id)
               JOIN subjects su USING (subject_id) WHERE su.level_code = $1 AND su.slug = $2 AND t.grade = $3 AND o.code = $4`,
            [level, subject, grade, q.slo],
          )
        ).rows[0];
        if (!slo) continue; // another grade's SLO
        const marks = q.type === "mcq" ? 1 : q.marks;
        const found = (await db.query<{ id: number }>("SELECT question_id AS id FROM questions WHERE slo_id = $1 AND stem = $2", [slo.id, q.stem])).rows[0];
        const id =
          found?.id ??
          (await db.query<{ id: number }>("INSERT INTO questions (slo_id, type, marks, stem) VALUES ($1, $2, $3, $4) RETURNING question_id AS id", [slo.id, q.type, marks, q.stem])).rows[0]!.id;
        loaded++;
        // Rewriting a question's scheme sends it back for approval, so one that
        // hasn't changed, and still cites the same passages, is left alone.
        const cited = q.type === "mcq" ? [] : await citations(db, slo.id, q);
        const hash = createHash("sha256").update(JSON.stringify([q, cited])).digest("hex");
        const same = (await db.query("SELECT 1 FROM questions WHERE question_id = $1 AND content_hash = $2", [id, hash])).rowCount;
        if (same) continue;
        if (q.type === "mcq") {
          await db.query("DELETE FROM question_options WHERE question_id = $1", [id]);
          for (const [i, option] of q.options.entries()) {
            const label = "ABCD"[i]!;
            await db.query("INSERT INTO question_options (question_id, label, text, is_key, why_wrong) VALUES ($1, $2, $3, $4, $5)", [id, label, option.text, label === q.correct, option.why_wrong ?? null]);
          }
        } else await saveScheme(db, id, q, cited);
        await db.query("UPDATE questions SET content_hash = $2 WHERE question_id = $1", [id, hash]);
      }
    }
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
  return `${loaded} questions loaded from ${files.length} file(s).`;
}
