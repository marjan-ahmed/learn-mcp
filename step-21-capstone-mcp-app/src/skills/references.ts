import type { MarkingConfig } from "../marking/rules";

// The skill's subject files, written from what each subject keeps in Neon (its
// subject.json, its SLOs and its approved old codes). A new subject gets its
// files by being loaded, with no new code and no deploy.

export type SubjectNotes = {
  level_code: string;
  slug: string;
  name: string;
  marking: MarkingConfig;
  command_words: Record<string, { rule: string }>;
  command_word_guide: { title: string; url: string } | null;
  topics: { grade: number; number: number; title: string }[];
  slos: { grade: number; topic: number; code: string; text: string; command_word: string; old_codes: string[] }[];
};

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const table = (head: string[], rows: string[][]) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");

export function referenceFiles(s: SubjectNotes): Record<string, string> {
  const title = `${s.name} (${s.level_code.toUpperCase()})`;
  const from = `Written by ${s.marking.written_by}.`;
  const topics = s.topics.filter((t) => s.marking.traps.some((x) => x.topic === t.number));
  const folder = `references/${s.level_code}-${s.slug}`;
  return {
    [`${folder}/marking-rules.md`]: `# Marking rules: ${title}\n\n${from}\n\n${s.marking.rules.map((r) => `- **${r.id}**: ${r.text}`).join("\n")}\n`,
    [`${folder}/traps.md`]: `# Common traps: ${title}\n\n${from}\n\n${
      topics
        .map((t) => `## Topic ${t.number}: ${t.title}\n\n${table(["Trap", "SLOs", "What goes wrong", "What to do"], s.marking.traps.filter((x) => x.topic === t.number).map((x) => [x.id, x.slos.join(", ") || "all", x.text, x.fix]))}`)
        .join("\n\n") || "None listed yet."
    }\n`,
    [`${folder}/command-words.md`]: `# Command words: ${title}\n\n${s.command_word_guide ? `In our own words, from [${s.command_word_guide.title}](${s.command_word_guide.url}).\n\n` : ""}${table(["Word", "What the answer must do"], Object.entries(s.command_words).map(([w, r]) => [w, r.rule]))}\n`,
    [`${folder}/slo-code-map.md`]: `# SLO codes: ${title}\n\nOld codes are listed only once a person has approved the match.\n\n${table(["Code", "Part", "What it covers", "Command word", "Old codes"], s.slos.map((o) => [o.code, o.grade % 2 ? "I" : "II", o.text, o.command_word, o.old_codes.join(", ") || "none"]))}\n`,
  };
}
