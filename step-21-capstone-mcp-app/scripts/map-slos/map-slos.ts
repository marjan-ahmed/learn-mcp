// npm run map-slos -- --level <ssc|hssc> --subject <name> --grade <9-12> [--step <step>]
//
// Decides once, offline, which source and pages teach each SLO. Run it after
// `npm run ingest -- ... --step passages`.
//
//   map       for each SLO: search, ask a model about the top 20 passages, save
//             proposals. SLOs already reviewed are left alone (--remap redoes
//             them, --slo 11.2.3 does one). Ends with the gaps report.
//   review    the review screen, on this computer only. Needs --by <your name>.
//   link      links SLOs from a file of checked quotes, links-<grade>.json. Lists what
//             it would do; --save with --by <your name> does it.
//   packets   builds any missing packet from the approved rows
//   gaps      SLOs with no full coverage approved at any rank
import { join } from "node:path";
import { parseArgs } from "node:util";
import pg from "pg";
import { embedTexts } from "../ingest/cloud.ts";
import { loadSubject, readJson } from "../ingest/config.ts";
import { gaps, rebuildPacket, scopeSlos, searchPassages, type Scope, type Slo } from "./db.ts";
import { DEFAULT_MODEL, judge } from "./judge.ts";
import { LinksFile, linkSlos } from "./link.ts";
import { startReview } from "./review.ts";
import { combine } from "./rules.ts";

const root = join(import.meta.dirname, "..", "..");
const { values: args } = parseArgs({
  options: {
    level: { type: "string" },
    subject: { type: "string" },
    grade: { type: "string" },
    step: { type: "string", default: "map" },
    slo: { type: "string" },
    remap: { type: "boolean", default: false },
    save: { type: "boolean", default: false },
    by: { type: "string" },
    port: { type: "string", default: "8799" },
  },
});

const STEPS = ["map", "review", "link", "packets", "gaps"];
const scope: Scope = { level: args.level ?? "", subject: args.subject ?? "", grade: Number(args.grade) };
const step = args.step;
if (!scope.level || !scope.subject || !scope.grade || !STEPS.includes(step)) {
  console.error(`Usage: npm run map-slos -- --level <ssc|hssc> --subject <name> --grade <9-12> [--step <${STEPS.join("|")}>]`);
  process.exit(1);
}
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set. It is the owner's connection string in .env.migrations.");
if ((step === "review" || args.save) && !args.by) throw new Error("Say who is reviewing: --by <your name>.");

const { dir, config } = await loadSubject(root, scope.level, scope.subject, scope.grade);
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, keepAlive: true });
db.on("error", (err) => console.error("connection error:", err.message));
await db.connect();

async function mapOne(slo: Slo, model: string): Promise<string> {
  const rule = config.command_words[slo.command_word]?.rule;
  if (!rule) throw new Error(`subject.json has no command-word rule for "${slo.command_word}" (SLO ${slo.code}).`);
  const query = `${slo.text} ${slo.depth_note ?? ""}`.trim();
  const [vector] = await embedTexts([query]);
  const found = await searchPassages(db, scope, query, vector!);
  const verdicts = new Map((await judge(slo, rule, found, model)).map((v) => [v.id, v]));
  const bySource = Map.groupBy(found, (p) => p.source_id);

  await db.query("BEGIN");
  try {
    await db.query("DELETE FROM slo_sources WHERE slo_id = $1", [slo.slo_id]);
    for (const [sourceId, passages] of bySource) {
      const judged = passages.map((p) => ({ passageId: p.passage_id, score: p.score, ...verdicts.get(p.passage_id)! }));
      await db.query("INSERT INTO slo_sources (slo_id, source_id, coverage, rank) VALUES ($1, $2, $3, $4)", [slo.slo_id, sourceId, combine(judged), passages[0]!.rank]);
      for (const j of judged) {
        await db.query(
          "INSERT INTO slo_source_passages (slo_id, source_id, passage_id, coverage, reason, score) VALUES ($1, $2, $3, $4, $5, $6)",
          [slo.slo_id, sourceId, j.passageId, j.coverage, j.reason.slice(0, 500), j.score],
        );
      }
    }
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  }
  const counts = [...verdicts.values()].reduce((n, v) => ({ ...n, [v.coverage]: n[v.coverage] + 1 }), { full: 0, partial: 0, none: 0 });
  return `${slo.code}: ${found.length} passages, ${counts.full} full, ${counts.partial} partial, ${counts.none} none`;
}

async function printGaps(): Promise<void> {
  const rows = await gaps(db, scope);
  if (rows.length === 0) console.log("\nNo gaps: every SLO has full coverage approved.");
  else {
    console.log(`\nGaps: ${rows.length} SLOs have no full coverage approved at any rank.`);
    console.table(rows.map((r) => ({ SLO: r.code, examined: r.examined, approved: r.now, "": r.waiting })));
  }
}

let keepOpen = false;
try {
  if (step === "map") {
    const all = (await scopeSlos(db, scope)).filter((s) => !args.slo || s.code === args.slo);
    if (all.length === 0) throw new Error("No SLO matches. Load the syllabus first.");
    const reviewed = new Set((await db.query<{ slo_id: number }>("SELECT DISTINCT slo_id FROM slo_sources WHERE status <> 'proposed'")).rows.map((r) => r.slo_id));
    const todo = all.filter((s) => args.remap || !reviewed.has(s.slo_id));
    if (todo.length < all.length) console.log(`${all.length - todo.length} already reviewed, left alone.`);
    const model = process.env.MAP_MODEL || DEFAULT_MODEL;
    console.log(`Judging with ${model}.`);
    for (const slo of todo) console.log(await mapOne(slo, model));
    await printGaps();
  } else if (step === "review") {
    keepOpen = true;
    await startReview(db, scope, args.by!, Number(args.port));
  } else if (step === "link") {
    const { links } = await readJson(join(dir, "library", `links-${scope.grade}.json`), LinksFile);
    for (const line of await linkSlos(db, scope, links, args.by ?? "", args.save)) console.log(line);
  } else if (step === "packets") {
    let built = 0;
    for (const slo of await scopeSlos(db, scope)) if (await rebuildPacket(db, slo.slo_id)) built++;
    console.log(`${built} packets built from approved rows.`);
    await printGaps();
  } else await printGaps();
} finally {
  if (!keepOpen) await db.end();
}
