import type { Icon, Ratios, Visual } from "../../widgets/shared/visual/types";
import listText from "./icon-library.txt?raw";
import { credit, ICONS, iconsFor, matches, RATIOS } from "./icons";
import { clean, LICENCES, MAX_BYTES, unsafe, urlOf, withViewBox } from "./svg";

// The rest of Bioicons (scripts/build-icon-library.ts): names here, pictures on
// GitHub. The Worker fetches one when a drawing uses it. The student's page never
// does, so it still loads nothing from outside. The address comes from this list at
// one fixed commit, never from what the assistant sent.

type Entry = { ratio: number; path: string };
let list: Map<string, Entry> | undefined;
export function library(): Map<string, Entry> {
  list ??= new Map(
    listText.trim().split("\n").map((line) => {
      const [name, ratio, path] = line.split("|") as [string, string, string];
      return [name, { ratio: Number(ratio), path }];
    }),
  );
  return list;
}

// Matched on the name, then its subject. A subject alone is not enough: "Animals" holds 300 icons.
export function findInLibrary(text: string, most = 12): { name: string; ratio: number }[] {
  return [...library()]
    .map(([name, { ratio, path }]) => ({ name, ratio, own: matches(text, name), subject: matches(text, path.split("/")[1]!) }))
    .filter((i) => i.own > 0)
    .sort((a, b) => b.own - a.own || b.subject - a.subject || a.name.length - b.name.length)
    .slice(0, most)
    .map(({ name, ratio }) => ({ name, ratio }));
}

const used = (v: Visual) => [...new Set((v.scene?.shapes ?? []).flatMap((s) => (s.kind === "icon" && s.icon ? [s.icon] : [])))];

// The sizes the check needs: Slate's own icons, and any from the library in this drawing.
export function ratiosFor(v: Visual): Ratios {
  const more = used(v).flatMap((name) => (library().has(name) ? [[name, library().get(name)!.ratio] as const] : []));
  return { ...Object.fromEntries(more), ...RATIOS };
}

// Each icon is part of one answer to the chat app, so a drawing gets only so many.
const MOST = 6;
const MOST_BYTES = 600_000;

// Stops reading once a file is too big, whatever size it said it was.
async function readText(res: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += part.byteLength;
    if (size > MAX_BYTES) throw new Error("too big");
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

async function fetchIcon({ ratio, path }: Entry): Promise<Icon> {
  // The file at a fixed commit never changes, so Cloudflare may keep it for a month.
  const res = await fetch(urlOf(path), { redirect: "manual", signal: AbortSignal.timeout(3000), cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 2_592_000, "300-599": 0 } } } as RequestInit);
  if (!res.ok || !res.body) throw new Error(`status ${res.status}`);
  const svg = withViewBox(clean(await readText(res)));
  if (!svg.startsWith("<svg") || unsafe(svg)) throw new Error("unsafe");
  const [licence, , author] = path.split("/") as [string, string, string];
  return { ratio, src: `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`, credit: credit({ author: author.replaceAll(/[-_]+/g, " "), licence: LICENCES[licence]! }) };
}

// Every icon one drawing uses, ready for its card. One that can't be fetched is left
// out, and the card shows a box with its name instead.
export async function allIconsFor(v: Visual): Promise<Record<string, Icon>> {
  const out = iconsFor(v);
  const wanted = used(v).filter((name) => !Object.hasOwn(ICONS, name) && library().has(name)).slice(0, MOST);
  const got = await Promise.all(
    wanted.map(async (name) => {
      try {
        return [name, await fetchIcon(library().get(name)!)] as const;
      } catch (error) {
        console.warn(JSON.stringify({ event: "icon_unavailable", icon: name, why: error instanceof Error ? error.message : "unknown" }));
        return undefined;
      }
    }),
  );
  let bytes = 0;
  for (const icon of got) if (icon && (bytes += icon[1].src.length) <= MOST_BYTES) out[icon[0]] = icon[1];
  return out;
}
