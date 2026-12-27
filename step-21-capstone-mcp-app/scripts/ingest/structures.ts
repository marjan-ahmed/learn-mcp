// Loads the structures an SLO's card draws. Each SMILES string goes through the
// same code that draws it, and its atoms are counted against the formula written
// beside it, so a slip in either is caught here. Replaced whole on each run.
import { join } from "node:path";
import type pg from "pg";
import { formula, layout, parseSmiles } from "../../widgets/shared/smiles.ts";
import { loadSubject, readJson, StructuresFile } from "./config.ts";

export async function loadStructures(db: pg.Client, root: string, level: string, subject: string, grade: number): Promise<string> {
  const { dir } = await loadSubject(root, level, subject, grade);
  const { structures } = await readJson(join(dir, `structures-${grade}.json`), StructuresFile);
  for (const s of structures) {
    const molecule = parseSmiles(s.smiles);
    layout(molecule);
    if (formula(molecule) !== s.formula) throw new Error(`${s.name} (SLO ${s.slo}): "${s.smiles}" is ${formula(molecule)}, not ${s.formula}.`);
  }
  const { rows } = await db.query<{ slo_id: number; code: string }>(
    `SELECT o.slo_id, o.code FROM slos o JOIN subtopics USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id)
      WHERE su.level_code = $1 AND su.slug = $2 AND t.grade = $3`,
    [level, subject, grade],
  );
  const ids = new Map(rows.map((r) => [r.code, r.slo_id]));
  await db.query("BEGIN");
  try {
    await db.query("DELETE FROM slo_structures WHERE slo_id = ANY ($1::int[])", [[...ids.values()]]);
    const position = new Map<string, number>();
    for (const s of structures) {
      const slo = ids.get(s.slo);
      if (!slo) throw new Error(`No SLO ${s.slo} in ${level} ${subject}, grade ${grade}.`);
      position.set(s.slo, (position.get(s.slo) ?? 0) + 1);
      await db.query("INSERT INTO slo_structures (slo_id, position, name, smiles, note) VALUES ($1, $2, $3, $4, $5)", [slo, position.get(s.slo), s.name, s.smiles, s.note]);
    }
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  }
  return `${structures.length} structures for ${new Set(structures.map((s) => s.slo)).size} SLOs.`;
}
