// Text handling with no database and no network, so the tests can cover it.

export type Cleanup = { watermarks: string[]; running_headers: string[] };

const PAGE_NUMBER = /^\s*(?:page\s*)?[-–—(\[]?\s*\d{1,4}\s*[-–—)\]]?\s*$/i;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Takes out the watermark, the running headers and the page number.
export function cleanPage(text: string, cleanup: Cleanup): string {
  const drop = [...cleanup.watermarks, ...cleanup.running_headers].map((s) => new RegExp(`^[\\s#*_>]*${escape(s)}[\\s*_]*$`, "i"));
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const kept = lines.filter((line) => !drop.some((r) => r.test(line)));
  // A number alone is a page number only at the top or the bottom of the page.
  const filled = kept.map((l, i) => (l.trim() === "" ? -1 : i)).filter((i) => i >= 0);
  const edges = new Set([...filled.slice(0, 2), ...filled.slice(-2)]);
  const out = kept.filter((line, i) => !(edges.has(i) && PAGE_NUMBER.test(line)));
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

// First or last lines that repeat on many pages are running headers or footers.
export function repeatedEdges(pages: string[]): string[] {
  const seen = new Map<string, number>();
  for (const page of pages) {
    const lines = page.split("\n").map((l) => l.trim()).filter((l) => l !== "");
    const edges = new Set([lines[0], lines.at(-1)].filter((l): l is string => !!l && !l.startsWith("#") && l.length <= 80));
    for (const line of edges) seen.set(line, (seen.get(line) ?? 0) + 1);
  }
  return [...seen].filter(([, n]) => n >= Math.max(5, Math.ceil(pages.length * 0.3))).map(([line]) => line);
}

export type Passage = { chapter: string; section: string; page_from: number; page_to: number; text: string; tokens: number };

export const MIN_WORDS = 200;
export const MAX_WORDS = 500;
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
// A heading that belongs to the section above it, not a new one.
const STAYS = /^(worked |solved )?(examples?|solution|activity|practice problem)\b/i;

type Block = { text: string; page: number };
type Section = { chapter: string; section: string; blocks: Block[] };

// The book's own headings, from the OCR: "# " a chapter, "## " and deeper a section.
function sections(pages: { page: number; text: string }[]): Section[] {
  const out: Section[] = [];
  let chapter = "";
  let current: Section = { chapter, section: "", blocks: [] };
  const start = (section: string) => {
    if (current.blocks.length > 0) out.push(current);
    current = { chapter, section, blocks: [] };
  };
  // "### Example 1" with its question in the next paragraph: they stay one block.
  let lead: Block | undefined;
  for (const { page, text } of pages) {
    for (const block of text.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean)) {
      const [first = "", ...rest] = block.split("\n");
      const heading = /^(#{1,6})\s+(.*)$/.exec(first);
      const example = heading !== null && STAYS.test(heading[2]!.replace(/[*_]/g, ""));
      if (example && rest.length === 0) {
        lead = { text: block, page };
        continue;
      }
      if (!heading || example) {
        current.blocks.push(lead ? { text: `${lead.text}\n\n${block}`, page: lead.page } : { text: block, page });
        lead = undefined;
        continue;
      }
      const title = heading[2]!.replace(/[*_]/g, "").trim();
      if (heading[1] === "#") chapter = title;
      start(title);
      if (rest.length > 0) current.blocks.push({ text: rest.join("\n").trim(), page });
    }
  }
  if (lead) current.blocks.push(lead);
  if (current.blocks.length > 0) out.push(current);
  return out;
}

// The chapter a passage is in, by the book's own list, or both when it runs from
// one into the next. Only the label changes, so a corrected list never undoes
// the review of a passage.
export function nameChapters(passages: Passage[], chapters: { page: number; title: string }[]): Passage[] {
  if (chapters.length === 0) return passages;
  const at = (page: number) => chapters.findLast((c) => c.page <= page)?.title ?? "";
  return passages.map((p) => ({ ...p, chapter: [...new Set([at(p.page_from), at(p.page_to)])].filter(Boolean).join(" / ") }));
}

// Passages of 200 to 500 words. A long section is cut between paragraphs, never
// just before a worked example; a short one joins its neighbour in the same
// chapter. A single paragraph over 500 words is kept whole.
export function splitIntoPassages(pages: { page: number; text: string }[]): Passage[] {
  type Part = { chapter: string; section: string; blocks: Block[]; words: number };
  const parts: Part[] = [];
  for (const s of sections(pages)) {
    let part: Part = { chapter: s.chapter, section: s.section, blocks: [], words: 0 };
    for (const block of s.blocks) {
      const n = words(block.text);
      const example = STAYS.test(block.text.replace(/^[#*_\s]+/, ""));
      if (part.words >= MIN_WORDS && part.words + n > MAX_WORDS && !example) {
        parts.push(part);
        part = { chapter: s.chapter, section: s.section, blocks: [], words: 0 };
      }
      part.blocks.push(block);
      part.words += n;
    }
    parts.push(part);
  }
  const merged: Part[] = [];
  for (const part of parts) {
    const last = merged.at(-1);
    if (last && last.chapter === part.chapter && (last.words < MIN_WORDS || part.words < MIN_WORDS) && last.words + part.words <= MAX_WORDS) {
      if (part.section !== last.section && part.section) last.blocks.push({ text: part.section, page: part.blocks[0]!.page });
      last.blocks.push(...part.blocks);
      last.words += part.words;
    } else merged.push(part);
  }
  return merged.map((p) => {
    const text = p.blocks.map((b) => b.text).join("\n\n");
    return { chapter: p.chapter, section: p.section, page_from: p.blocks[0]!.page, page_to: p.blocks.at(-1)!.page, text, tokens: Math.ceil(text.length / 4) };
  });
}

// The part of the shorter text's word triples that the other text also has, 0 to 1.
export function sharedWords(a: string, b: string): number {
  const triples = (s: string) => {
    const w = s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    return new Set(w.slice(2).map((_, i) => `${w[i]} ${w[i + 1]} ${w[i + 2]}`));
  };
  const [x, y] = [triples(a), triples(b)];
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  return small.size === 0 ? 0 : [...small].filter((t) => big.has(t)).length / small.size;
}
