import { ResourceNotFoundError, ResourceTemplate, type McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { slosOf, type SloRow } from "./content";
import { forTenant } from "./db/tenant";
import { readProfile } from "./profile";
import { getTenant } from "./tenant";
import { safeDbErrorFields } from "./tools/errors";

// Reference data a person can attach to a chat before asking anything: a
// topic's SLO list, and a subject's command-word rules. Both are written from
// Neon on each read, so there is no second copy to keep right, and a new
// subject appears without new code. They hold shared content and no one's
// records, but are read as the caller, like everything else.

const PRIVATE = { ttlMs: 0, cacheScope: "private" } as const;
const MARKDOWN = "text/markdown";

type Topic = { level: string; subject: string; name: string; grade: number; number: number; title: string };
type Words = { name: string; words: Record<string, { rule: string; source: string }>; guide: { title: string; url: string } | null };

const part = (level: string, grade: number) => `${level.toUpperCase()} Part ${grade % 2 ? "I" : "II"}`;

async function topics(c: Client): Promise<Topic[]> {
  const { rows } = await c.query<Topic>(
    `SELECT DISTINCT su.level_code AS level, su.slug AS subject, su.name, t.grade, t.number, t.title
       FROM slos o JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id) JOIN subjects su USING (subject_id)
      ORDER BY 1, 2, 4, 5`,
  );
  return rows;
}

// Only the signed-in student's own part and subjects, once they have saved them.
async function ownTopics(c: Client): Promise<Topic[]> {
  const profile = await readProfile(c, getTenant());
  const all = await topics(c);
  return profile ? all.filter((t) => t.grade === profile.grade && profile.subjects.includes(t.subject)) : all;
}

async function commandWords(c: Client, level: string, subject: string): Promise<Words | undefined> {
  const { rows } = await c.query<Words>(
    `SELECT name, config -> 'command_words' AS words, config -> 'command_word_guide' AS guide
       FROM subjects WHERE level_code = $1 AND slug = $2 AND config ? 'command_words'`,
    [level, subject],
  );
  return rows[0];
}

export function sloListText(level: string, subject: string, slos: SloRow[]): string {
  const first = slos[0]!;
  return [
    `# Topic ${first.topic}: ${first.topic_title} (${subject}, ${part(level, first.grade)})`,
    "",
    "The syllabus outcomes in Slate's own words.",
    "",
    ...slos.map((s) => `- **${s.code}** [${s.command_word}] ${s.text} (book coverage: ${s.coverage}${s.examined ? "" : "; not examined"})`),
    "",
  ].join("\n");
}

export function commandWordsText(level: string, w: Words): string {
  return [
    `# Command words: ${w.name} (${level.toUpperCase()})`,
    "",
    "What an answer must do for each word, in Slate's own words.",
    ...(w.guide ? [`Official guide: [${w.guide.title}](${w.guide.url})`] : []),
    "",
    ...Object.entries(w.words).map(([word, r]) => `- **${word}**: ${r.rule} (${r.source})`),
    "",
  ].join("\n");
}

// A list that fails must not take the widget pages in the same list down with it.
async function listed<T>(read: (c: Client) => Promise<T[]>): Promise<T[]> {
  try {
    return await forTenant(getTenant(), read);
  } catch (err) {
    console.error(JSON.stringify({ event: "db_error", resource: "list", ...safeDbErrorFields(err) }));
    return [];
  }
}

const missing = (uri: URL) => new ResourceNotFoundError(uri.href, `Slate has nothing at ${uri.href}. List the resources again to see what there is.`);

export function registerReferenceResources(server: McpServer): void {
  server.registerResource(
    "slo-list",
    new ResourceTemplate("slate://slos/{level}/{subject}/{grade}/{topic}", {
      list: async () => ({
        resources: (await listed(ownTopics)).map((t) => ({
          uri: `slate://slos/${t.level}/${t.subject}/${t.grade}/${t.number}`,
          name: `${t.level}-${t.subject}-${t.grade}-${t.number}`,
          title: `${t.name} ${part(t.level, t.grade)}, Topic ${t.number}: ${t.title}`,
          mimeType: MARKDOWN,
        })),
      }),
    }),
    { title: "SLO list", description: "One topic's SLOs, each with its command word and how much of it the approved books cover.", mimeType: MARKDOWN, cacheHint: PRIVATE },
    async (uri, { level, subject, grade, topic }) => {
      if (!/^\d{1,2}$/.test(String(grade)) || !/^\d{1,3}$/.test(String(topic))) throw missing(uri);
      const slos = await forTenant(getTenant(), async (c) => {
        const own = await ownTopics(c);
        const mine = own.some((t) => t.level === String(level) && t.subject === String(subject) && t.grade === Number(grade) && t.number === Number(topic));
        return mine ? slosOf(c, { level: String(level), subject: String(subject), grade: Number(grade), topic: String(topic) }) : [];
      });
      if (slos.length === 0) throw missing(uri);
      return { contents: [{ uri: uri.href, mimeType: MARKDOWN, text: sloListText(String(level), String(subject), slos) }] };
    },
  );

  server.registerResource(
    "command-words",
    new ResourceTemplate("slate://command-words/{level}/{subject}", {
      list: async () => ({
        resources: [...new Map((await listed(ownTopics)).map((t) => [`${t.level}/${t.subject}`, t])).entries()].map(([path, t]) => ({
          uri: `slate://command-words/${path}`,
          name: `${t.level}-${t.subject}-command-words`,
          title: `Command words: ${t.name} (${t.level.toUpperCase()})`,
          mimeType: MARKDOWN,
        })),
      }),
    }),
    { title: "Command words", description: "What an answer must do for each command word in a subject, with a link to AKU-EB's guide.", mimeType: MARKDOWN, cacheHint: PRIVATE },
    async (uri, { level, subject }) => {
      const words = await forTenant(getTenant(), (c) => commandWords(c, String(level), String(subject)));
      if (!words) throw missing(uri);
      return { contents: [{ uri: uri.href, mimeType: MARKDOWN, text: commandWordsText(String(level), words) }] };
    },
  );
}
