// npm run eval:intents   the 11 phrases in evals/intents.json
// npm run eval:prompts   the 29 student prompts in evals/student-prompts.json
//
// Does a model open the right screen from what a student says? It gets the
// server's instructions and the tool list exactly as a client does
// (evals/tools.json, which test/plain-descriptions.test.ts keeps up to date), and
// names the one tool it would call. Needs GEMINI_API_KEY; EVAL_MODEL picks
// another model.
//
// This checks the words, not the clients: Claude and ChatGPT choose with their
// own models, so the live phrases in evals/intents.json are tried there too.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { INSTRUCTIONS } from "../src/instructions.ts";
import { runModel } from "./ingest/cloud.ts";

const folder = join(import.meta.dirname, "..", "evals");
// `also` lists other first calls that serve the student as well. "none" means
// the assistant should answer without a tool.
const file = process.argv[2] ?? "intents.json";
if (!/^[a-z-]+\.json$/.test(file)) throw new Error("Name a file in evals/, such as student-prompts.json.");
const { intents } = JSON.parse(await readFile(join(folder, file), "utf8")) as { intents: { say: string; tool: string; also?: string[] }[] };
const tools = JSON.parse(await readFile(join(folder, "tools.json"), "utf8")) as { name: string; page: string | null }[];
const model = process.env.EVAL_MODEL || "gemini-3.5-flash-lite";

const reply = await runModel(
  model,
  `${INSTRUCTIONS}\n\nTools:\n${JSON.stringify(tools.map(({ page: _, ...t }) => t), null, 1)}\n\n` +
    `The student's profile is already known: SSC Part II, chemistry. Each line below starts a separate chat. For each, name the one tool to call next, or none if no tool should be called.\n` +
    `${intents.map((t, i) => `${i + 1}. ${t.say}`).join("\n")}\n\nReply with JSON only: {"tools":["name", ...]}, one for each line, in order.`,
  true,
);
const parsed = JSON.parse(reply.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, "")) as { tools?: string[] } | string[] | { tools?: string[] }[];
// Some models leave the wrapper out or put it in a list.
// It sometimes writes null for no tool.
const named = Array.isArray(parsed) ? parsed.flatMap((x) => (typeof x === "string" ? [x] : (x.tools ?? []))) : (parsed.tools ?? []);
const picked = named.map((name: string | null) => name ?? "none");
if (picked.length !== intents.length) throw new Error(`The model named ${picked.length} tools for ${intents.length} lines. Run it again.`);
const screens = new Set<string>();
let failed = 0;
for (const [i, t] of intents.entries()) {
  const ok = picked[i] === t.tool || (t.also ?? []).includes(picked[i] ?? "");
  if (ok) screens.add(tools.find((x) => x.name === picked[i])?.page ?? "");
  else failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${t.say}  -> ${picked[i]}${ok ? "" : `, expected ${[t.tool, ...(t.also ?? [])].join(" or ")}`}`);
}
screens.delete("");
console.log(`${model}: ${intents.length - failed}/${intents.length} right, ${screens.size} different screens.`);
if (failed || screens.size < 3) process.exitCode = 1;
