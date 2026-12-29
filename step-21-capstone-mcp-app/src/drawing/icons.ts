import type { Icon, Ratios, Visual } from "../../widgets/shared/visual/types";
import artText from "./icon-art.json?raw";
import index from "./icons.json";

// Slate's icons, from Bioicons (scripts/build-icons.ts). The assistant sees names
// only. The pictures go to the card beside the result, so they cost no reading.

type Entry = { ratio: number; words: string; author: string; licence: string; source: string };
export const ICONS: Record<string, Entry> = index;
export const RATIOS: Ratios = Object.fromEntries(Object.entries(ICONS).map(([name, i]) => [name, i.ratio]));

// A megabyte of text, so it is read on the first drawing that has an icon.
let art: Record<string, string> | undefined;

export const credit = ({ author, licence }: Pick<Entry, "author" | "licence">) => (licence.startsWith("CC BY") ? `${author} (${licence}), from bioicons.com` : undefined);

// The icons one drawing uses, ready for its card.
export function iconsFor(v: Visual): Record<string, Icon> {
  const names = new Set((v.scene?.shapes ?? []).flatMap((s) => (s.kind === "icon" && s.icon && Object.hasOwn(ICONS, s.icon) ? [s.icon] : [])));
  if (names.size === 0) return {};
  art ??= JSON.parse(artText) as Record<string, string>;
  return Object.fromEntries(
    [...names].map((name) => {
      const src = `data:image/svg+xml;base64,${Buffer.from(art![name]!, "utf8").toString("base64")}`;
      return [name, { ratio: ICONS[name]!.ratio, src, credit: credit(ICONS[name]!) }];
    }),
  );
}

const SMALL = new Set(["the", "and", "for", "with", "from", "how", "why", "what", "into", "between", "does", "are"]);
const stems = (text: string) => (text.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter((w) => !SMALL.has(w)).map((w) => w.replace(/(ies|es|s)$/, ""));

// How many of the words in `text` are also in `own`.
export const matches = (text: string, own: string) => {
  const asked = new Set(stems(text));
  return new Set(stems(own).filter((w) => asked.has(w))).size;
};

// The icons whose name or subject shares a word with what is being drawn, closest first.
export function findIcons(text: string, most = 12): string[] {
  const score = (name: string) => matches(text, name) * 3 + matches(text, ICONS[name]!.words);
  return Object.keys(ICONS)
    .map((name) => [name, score(name)] as const)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, most)
    .map(([name]) => name);
}
