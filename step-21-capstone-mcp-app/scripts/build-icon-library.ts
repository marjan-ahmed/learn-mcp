// Lists the rest of Bioicons, so a drawing can use an icon Slate doesn't hold. Run it
// by hand after build-icons.ts: node scripts/build-icon-library.ts [cache folder]
//
// It writes src/drawing/icon-library.txt: one line an icon, "name|ratio|path". It
// opens every file once and leaves out one that is missing, too big, unsafe or
// broken, or is named in icons-skip.txt. The pictures stay on GitHub: the Worker
// fetches one when a drawing needs it. No person has looked at these.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import index from "../src/drawing/icons.json" with { type: "json" };
import { clean, COMMIT, goodRatio, LICENCES, MAX_BYTES, ratioOf, unsafe, urlOf, withViewBox } from "../src/drawing/svg.ts";

const CACHE = process.argv[2];
if (CACHE) mkdirSync(CACHE, { recursive: true });
const skip = new Set(readFileSync(new URL("./icons-skip.txt", import.meta.url), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")));
const held = new Set(Object.values(index).map((i) => i.source));

const { tree } = (await (await fetch(`https://api.github.com/repos/duerrsimon/bioicons/git/trees/${COMMIT}?recursive=1`)).json()) as { tree: { path: string; size?: number }[] };
const files = tree.filter((t) => t.path.startsWith("static/icons/") && t.path.endsWith(".svg")).map((t) => ({ path: t.path.slice("static/icons/".length), size: t.size ?? 0 }));

const left: Record<string, number> = {};
const drop = (why: string) => void (left[why] = (left[why] ?? 0) + 1);
const kept: { path: string; ratio: number }[] = [];

async function look({ path, size }: { path: string; size: number }): Promise<void> {
  if (!LICENCES[path.split("/")[0]!]) return drop("share-alike or unknown licence");
  if (path.split("/").length !== 4 || path.includes("|")) return drop("not in a licence/subject/author folder");
  if (held.has(path)) return drop("already in Slate");
  if (skip.has(path)) return drop("in icons-skip.txt");
  if (size > MAX_BYTES) return drop("too big");
  const saved = CACHE && `${CACHE}/${path.replace(/[^\w.-]+/g, "_")}`;
  let text = saved && existsSync(saved) ? readFileSync(saved, "utf8") : undefined;
  for (let go = 0; text === undefined && go < 3; go++) {
    const res = await fetch(urlOf(path), { signal: AbortSignal.timeout(20_000) }).catch(() => undefined);
    if (res?.status === 404) return drop("not found");
    if (res?.ok) text = await res.text().catch(() => undefined);
  }
  if (text === undefined) throw new Error(`${path} could not be fetched. Run this again.`);
  if (saved) writeFileSync(saved, text);
  const svg = withViewBox(clean(text));
  if (!svg.startsWith("<svg") || !svg.endsWith("</svg>")) return drop("not a plain SVG");
  // A name for a character that only the dropped DOCTYPE explained.
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/i.test(svg)) return drop("broken without its DOCTYPE");
  if (unsafe(svg)) return drop("unsafe");
  const ratio = ratioOf(svg);
  if (!goodRatio(ratio)) return drop("no readable size");
  kept.push({ path, ratio });
}

const queue = [...files];
await Promise.all(Array.from({ length: 16 }, async () => { for (let f = queue.pop(); f; f = queue.pop()) await look(f); }));

const names = new Set(Object.keys(index));
const lines = kept
  .sort((a, b) => (a.path < b.path ? -1 : 1))
  .map(({ path, ratio }) => {
    const base = path.split("/")[3]!.slice(0, -4).normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 34) || "icon";
    let name = base;
    for (let n = 2; names.has(name); n++) name = `${base}-${n}`;
    names.add(name);
    return `${name}|${ratio}|${path}`;
  });
writeFileSync(new URL("../src/drawing/icon-library.txt", import.meta.url), `${lines.join("\n")}\n`);
console.log(`${lines.length} icons listed of ${files.length}, ${Math.round(lines.join("\n").length / 1024)} KB. Left out:`, left);
