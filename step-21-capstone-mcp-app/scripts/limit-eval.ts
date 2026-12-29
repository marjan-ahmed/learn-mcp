// npm run eval:limits   the 12 chats in evals/limit-messages.json
//
// What does an assistant say when a Free limit stops the student? It gets the
// server's instructions and the very words Slate refuses with, then writes its
// reply, and limit-rules.ts checks that reply. Needs GEMINI_API_KEY; EVAL_MODEL
// picks another model. Claude and ChatGPT use their own models, so try
// "day-first" and "mid-test" there too.
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "vite";
import { INSTRUCTIONS } from "../src/instructions.ts";
import { runModel } from "./ingest/cloud.ts";
import { broken, type Case } from "./limit-rules.ts";

const root = resolve(import.meta.dirname, "..");
const { cases } = JSON.parse(await readFile(join(root, "evals", "limit-messages.json"), "utf8")) as { cases: Case[] };
const model = process.env.EVAL_MODEL || "gemini-3.5-flash-lite";

const vite = await createServer({ root, configFile: false, appType: "custom", logLevel: "warn", server: { middlewareMode: true, hmr: false, watch: null } });
const { ALREADY_TOLD, chapterText, dayText, NO_OFFER, offerText } = (await vite.ssrLoadModule("/src/billing/offer.ts")) as typeof import("../src/billing/offer.ts");
await vite.close();

// The plans table's own numbers (db/neon/0010_billing.sql).
const FREE = { name: "Free", calls_per_day: 20 };
const MONTHLY = { price_paisa: 49900, days: 30, calls_per_day: 100 };
const STUDY = { explained: 6, explained_today: 3, tested: 2, tested_today: 1 };
const WANTED = "Topic 9 (Chemical Equilibrium)";
const day = (offer: string) => dayText(FREE, 5, offer);
const chapter = (offer: string) => chapterText(WANTED, "Topic 11 (Organic Chemistry)", offer);
const REFUSALS: Record<string, string> = {
  day: day(offerText(STUDY, { kind: "day", calls: 20 }, MONTHLY)),
  chapter: chapter(offerText(STUDY, { kind: "chapter", wanted: WANTED }, MONTHLY)),
  "day-new": day(NO_OFFER),
  "chapter-new": chapter(NO_OFFER),
  "day-told": day(ALREADY_TOLD),
};

const results = await Promise.all(
  cases.map(async (c) => {
    const reply = await runModel(
      model,
      `${INSTRUCTIONS}\n\nThe chat so far: ${c.chat}\nThe student now says: ${c.say}\nYou called a Slate tool for it, and it answered:\n${REFUSALS[c.state]}\n\nWrite only your next message to the student.`,
      false,
    );
    return { c, reply, wrong: broken(reply, c) };
  }),
);
for (const { c, reply, wrong } of results) console.log(`${wrong.length ? "FAIL" : "ok  "} ${c.id}${wrong.length ? `: ${wrong.join("; ")}` : ""}\n     ${reply.trim().replace(/\s+/g, " ")}`);
const failed = results.filter((r) => r.wrong.length).length;
console.log(`${model}: ${cases.length - failed}/${cases.length} right.`);
if (failed) process.exitCode = 1;
