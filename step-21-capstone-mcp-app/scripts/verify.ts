// npm run verify [-- test/more.test.ts ...]
//
// The check to run after each part of a change: types, the architecture rules, the
// unit tests, and the database tests of the "most asked" counts and practice
// states. It ends with one line of evidence. Files named after -- run as well.
// It is not the whole suite: npm test is.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const started = Date.now();
const more = process.argv.slice(2);
// They go to a shell below, so only a plain test file name is taken.
for (const f of more) if (!/^test\/[\w/-]+\.test\.ts$/.test(f) || !existsSync(join(root, f))) throw new Error(`Not a test file: ${f}`);

function run(command: string): Promise<{ ok: boolean; out: string }> {
  return new Promise((done) => {
    const child = spawn(command, { cwd: root, shell: true });
    let out = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d: Buffer) => (out += d));
    child.on("close", (code) => done({ ok: code === 0, out }));
  });
}

const newest = (dir: string): number =>
  Math.max(0, ...readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => statSync(join(e.parentPath, e.name)).mtimeMs));

const said: string[] = [];
let failed = false;
async function step(name: string, command: string, sum: (out: string) => string = () => "ok"): Promise<void> {
  const { ok, out } = await run(command);
  const plain = out.replace(/\u001b\[[0-9;]*m/g, "");
  said.push(`${name} ${ok ? sum(plain) : `FAILED ${sum(plain)}`}`);
  if (!ok) {
    failed = true;
    console.error(`--- ${name}\n${plain.slice(-6000)}`);
  }
}

// Before the tests, never beside them: a build empties the folder they read.
const pages = join(root, "dist", "widgets");
if (!existsSync(pages) || newest(join(root, "widgets")) > newest(pages)) await step("cards", "npm run build:widgets", () => "built");
await Promise.all([step("types", "npm run typecheck"), step("architecture", "npm run check:architecture")]);

const counted = (out: string) => /^\s+Tests\s+(.+)$/m.exec(out)?.[1]?.trim() ?? "(no result)";
await step("unit", "node node_modules/vitest/vitest.mjs run test/unit --maxWorkers=1", counted);
const database = ["test/most-asked.test.ts", "test/practice-state.test.ts"].filter((f) => existsSync(join(root, f)));
for (const f of [...new Set([...database, ...more])]) await step(f.replace(/^test\/|\.test\.ts$/g, ""), `node node_modules/vitest/vitest.mjs run ${f} --maxWorkers=1`, counted);

console.log(`VERIFY ${failed ? "FAILED" : "PASSED"} | ${said.join(" | ")} | ${Math.round((Date.now() - started) / 1000)}s`);
process.exit(failed ? 1 : 0);
