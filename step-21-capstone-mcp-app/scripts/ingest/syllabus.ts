// Loads a grade's topics, SLOs, sources, paper pattern and pacing. Safe to run
// again: rows are matched by their natural keys and updated.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";
import { loadSubject, PacingFile, readJson, SloFile } from "./config.ts";

export async function loadSyllabus(db: pg.Client, root: string, level: string, subject: string, grade: number): Promise<string> {
  const { dir, config, grade: g } = await loadSubject(root, level, subject, grade);
  const slos = await readJson(join(dir, "syllabus", `slos-${grade}.json`), SloFile);
  const id = async (sql: string, values: unknown[]): Promise<number> => (await db.query<{ id: number }>(sql, values)).rows[0]!.id;

  await db.query("BEGIN");
  try {
    const subjectId = await id(
      `INSERT INTO subjects (level_code, slug, name, config) VALUES ($1, $2, $3, $4)
       ON CONFLICT (level_code, slug) DO UPDATE SET name = excluded.name, config = excluded.config RETURNING subject_id AS id`,
      [level, subject, config.name, JSON.stringify(config)],
    );
    const topicIds = new Map<number, number>();
    for (const t of g.topics) {
      topicIds.set(
        t.number,
        await id(
          `INSERT INTO topics (subject_id, grade, number, title, free) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (subject_id, grade, number) DO UPDATE SET title = excluded.title, free = excluded.free RETURNING topic_id AS id`,
          [subjectId, grade, t.number, t.title, t.free],
        ),
      );
    }
    const subtopicIds = new Map<string, number>();
    let count = 0;
    for (const t of slos.topics) {
      const topicId = topicIds.get(t.number);
      if (!topicId) throw new Error(`slos-${grade}.json has topic ${t.number}, which subject.json doesn't list.`);
      for (const st of t.subtopics) {
        const subtopicId = await id(
          `INSERT INTO subtopics (topic_id, number, title) VALUES ($1, $2, $3)
           ON CONFLICT (topic_id, number) DO UPDATE SET title = excluded.title RETURNING subtopic_id AS id`,
          [topicId, st.number, st.title],
        );
        subtopicIds.set(`${t.number}.${st.number}`, subtopicId);
        for (const s of st.slos) {
          await db.query(
            `INSERT INTO slos (subtopic_id, code, text, command_word, level, depth_note, examined, official_text) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (subtopic_id, code) DO UPDATE SET text = excluded.text, command_word = excluded.command_word,
               level = excluded.level, depth_note = excluded.depth_note, examined = excluded.examined,
               official_text = coalesce(excluded.official_text, slos.official_text)`,
            [subtopicId, s.code, s.text, s.command_word, s.level, s.depth_note, s.examined, s.official_text ?? null],
          );
          count++;
        }
      }
    }
    // Which of the subject's sources this grade uses is replaced whole.
    await db.query("DELETE FROM source_grades g USING sources s WHERE g.source_id = s.source_id AND s.subject_id = $1 AND g.grade = $2", [subjectId, grade]);
    for (const s of g.sources) {
      const sourceId = await id(
        `INSERT INTO sources (subject_id, slug, title, publisher, edition, kind, aku_rank) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (subject_id, slug) DO UPDATE SET title = excluded.title, publisher = excluded.publisher,
           edition = excluded.edition, kind = excluded.kind, aku_rank = excluded.aku_rank RETURNING source_id AS id`,
        [subjectId, s.slug, s.title, s.publisher, s.edition, s.kind, s.aku_rank],
      );
      await db.query("INSERT INTO source_grades (source_id, grade) VALUES ($1, $2)", [sourceId, grade]);
    }
    // The paper pattern is replaced whole.
    await db.query("DELETE FROM paper_blueprints WHERE subject_id = $1 AND grade = $2", [subjectId, grade]);
    for (const p of g.blueprint.papers) {
      const blueprintId = await id(
        "INSERT INTO paper_blueprints (subject_id, grade, paper, edition, minutes, marks) VALUES ($1, $2, $3, $4, $5, $6) RETURNING blueprint_id AS id",
        [subjectId, grade, p.paper, g.blueprint.edition, p.minutes, p.marks],
      );
      for (const [i, section] of p.sections.entries()) {
        const sectionId = await id(
          "INSERT INTO blueprint_sections (blueprint_id, position, type, question_count, marks_each) VALUES ($1, $2, $3, $4, $5) RETURNING section_id AS id",
          [blueprintId, i + 1, section.type, section.count, section.marks_each],
        );
        for (const [choice, topics] of section.choices.entries()) {
          for (const t of topics) {
            await db.query("INSERT INTO blueprint_section_topics (section_id, topic_id, choice) VALUES ($1, $2, $3)", [sectionId, topicIds.get(t), choice + 1]);
          }
        }
      }
    }
    let pacing = "no pacing file yet";
    const pacingPath = join(dir, "syllabus", `pacing-${grade}.json`);
    if (existsSync(pacingPath)) {
      const file = await readJson(pacingPath, PacingFile);
      for (const p of file.periods) {
        const subtopicId = subtopicIds.get(`${p.topic}.${p.subtopic}`);
        if (!subtopicId) throw new Error(`pacing: no subtopic ${p.topic}.${p.subtopic}.`);
        await db.query(
          "INSERT INTO pacing (subtopic_id, guide_edition, periods) VALUES ($1, $2, $3) ON CONFLICT (subtopic_id, guide_edition) DO UPDATE SET periods = excluded.periods",
          [subtopicId, file.edition, p.periods],
        );
      }
      pacing = `${file.periods.length} pacing rows`;
    }
    await db.query("COMMIT");
    return `Loaded ${g.topics.length} topics, ${count} SLOs, ${g.sources.length} sources and ${g.blueprint.papers.length} papers; ${pacing}.`;
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  }
}
