// npm run site:asked
//
// Writes src/site/most-asked.json, which the website's "Most asked" section shows,
// from every content/<level>/<subject>/trends-<grade>.json. Run it after a trends
// file changes. Only counts, years, SLO numbers and Slate's own titles go in.
import { glob, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TrendsFile } from "./ingest/config.ts";
import { type Part, topIdeas } from "../src/site/top-ideas.ts";

const content = join(import.meta.dirname, "..", "content");
const read = async (path: string) => JSON.parse(await readFile(join(content, path), "utf8"));

const parts: Part[] = [];
for (const file of (await Array.fromAsync(glob("*/*/trends-*.json", { cwd: content }))).sort()) {
  const [level, subject, name] = file.split(/[\\/]/) as [string, string, string];
  const grade = Number(/\d+/.exec(name)![0]);
  const { name: title, grades } = (await read(`${level}/${subject}/subject.json`)) as { name: string; grades: Record<string, { topics: { number: number; title: string }[] }> };
  const titles = new Map(grades[String(grade)]!.topics.map((t) => [t.number, t.title]));
  parts.push(topIdeas(`${level.toUpperCase()} Part ${grade % 2 ? "I" : "II"} ${title}`, titles, TrendsFile.parse(await read(file))));
}
await writeFile(join(content, "..", "src", "site", "most-asked.json"), `${JSON.stringify({ parts }, null, 1)}\n`);
console.log(`${parts.length} part(s), ${parts.flatMap((p) => p.topics).length} topics, ${parts.flatMap((p) => p.topics.flatMap((t) => t.ideas)).length} ideas.`);
