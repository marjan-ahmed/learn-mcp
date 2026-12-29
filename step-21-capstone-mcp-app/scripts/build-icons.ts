// Builds Slate's icon set for drawings from Bioicons (https://bioicons.com), at one
// fixed commit. Run it by hand when the list changes: node scripts/build-icons.ts
//
// It writes src/drawing/icons.json (names, sizes and credits) and
// src/drawing/icon-art.json (the pictures). Icons come from strangers, so one that
// holds a script, an outside link or anything else that could act is refused here,
// and the card still shows each as an image, where nothing inside can run.
//
// CC0, MIT, BSD and CC BY only. CC BY-SA is left out: it would put its own terms on
// a drawing. The card prints the credit that CC BY asks for.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { clean, COMMIT, goodRatio, LICENCES, ratioOf, unsafe, urlOf, withViewBox } from "../src/drawing/svg.ts";

const CACHE = process.argv[2]; // A folder to keep the downloads in, so a second run is quick.

// Slate's name, the file in Bioicons, and other words a search should find it by.
const LIST = readFileSync(new URL("./icons.txt", import.meta.url), "utf8")
  .split("\n")
  .filter((line) => line.trim() && !line.startsWith("#"))
  .map((line) => line.split("|").map((part) => part.trim()) as [string, string, string, string?]);

const tree = (await (await fetch(`https://api.github.com/repos/duerrsimon/bioicons/git/trees/${COMMIT}?recursive=1`)).json()) as { tree: { path: string }[] };
const paths = tree.tree.map((t) => t.path).filter((p) => p.startsWith("static/icons/") && p.endsWith(".svg"));

async function download(path: string): Promise<string> {
  const saved = CACHE && `${CACHE}/${path.replace(/[^\w.-]+/g, "_")}`;
  if (saved && existsSync(saved)) return readFileSync(saved, "utf8");
  const res = await fetch(urlOf(path.slice("static/icons/".length)));
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  const text = await res.text();
  if (saved) (mkdirSync(CACHE!, { recursive: true }), writeFileSync(saved, text));
  return text;
}

const index: Record<string, { ratio: number; words: string; author: string; licence: string; source: string }> = {};
const art: Record<string, string> = {};
const refused: string[] = [];
await Promise.all(
  LIST.map(async ([name, file, words, crop]) => {
    const found = paths.filter((p) => p.endsWith(`/${file}.svg`) && LICENCES[p.split("/")[2]!]);
    if (found.length !== 1) throw new Error(`${name}: ${found.length} files called ${file}`);
    const [, , licence, , author] = found[0]!.split("/");
    let svg = clean(await download(found[0]!));
    const bad = unsafe(svg);
    if (bad) return void refused.push(`${name}: ${bad}`);
    if (crop) svg = svg.replace(/viewBox="[^"]+"/, `viewBox="${crop}"`);
    svg = withViewBox(svg);
    const ratio = ratioOf(svg);
    if (!goodRatio(ratio)) throw new Error(`${name}: its size can't be read.`);
    index[name] = { ratio, words: words ?? "", author: author!.replaceAll(/[-_]+/g, " "), licence: LICENCES[licence!]!, source: found[0]!.slice("static/icons/".length) };
    art[name] = svg;
  }),
);
if (refused.length) throw new Error(`Refused, because each holds something that could act or load:\n${refused.join("\n")}`);
const sorted = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(new URL("../src/drawing/icons.json", import.meta.url), `${JSON.stringify(sorted(index), null, 1)}\n`);
writeFileSync(new URL("../src/drawing/icon-art.json", import.meta.url), `${JSON.stringify(sorted(art), null, 1)}\n`);
console.log(`${LIST.length} icons, ${Math.round(JSON.stringify(art).length / 1024)} KB`);
