import { SkillsExtension, skillEntry, type Skill, type SkillReadResult, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import { forTenant } from "../db/tenant";
import { getTenant } from "../tenant";
import examiner from "./akueb-examiner/SKILL.md?raw";
import { referenceFiles, type SubjectNotes } from "./references";

// Skills over MCP (the extension io.modelcontextprotocol/skills), as step 10
// built it. One skill, the examiner's marking procedure, which names no subject.
// Its reference files are written on each request from the subjects in Neon that
// have marking rules. They are the same for everyone and hold no one's records.
//
// A client with no skill support loses nothing it needs: the server instructions
// say to mark with check_answer, and check_answer returns the same rules.

const NAME = "akueb-examiner";
const URI = `skill://${NAME}/SKILL.md`;

async function files(): Promise<Record<string, string>> {
  const { rows } = await forTenant(getTenant(), (c) =>
    c.query<SubjectNotes>(
      `SELECT su.level_code, su.slug, su.name, su.config -> 'marking' AS marking, coalesce(su.config -> 'command_words', '{}') AS command_words,
              su.config -> 'command_word_guide' AS command_word_guide,
              coalesce((SELECT json_agg(json_build_object('grade', t.grade, 'number', t.number, 'title', t.title) ORDER BY t.grade, t.number)
                          FROM topics t WHERE t.subject_id = su.subject_id), '[]') AS topics,
              coalesce((SELECT json_agg(json_build_object('grade', t.grade, 'topic', t.number, 'code', o.code, 'text', o.text, 'command_word', o.command_word,
                                 'old_codes', ARRAY(SELECT m.old_code FROM slo_code_map m WHERE m.slo_id = o.slo_id AND m.status = 'approved' ORDER BY 1))
                               ORDER BY t.grade, t.number, o.slo_id)
                          FROM slos o JOIN subtopics st USING (subtopic_id) JOIN topics t USING (topic_id) WHERE t.subject_id = su.subject_id), '[]') AS slos
         FROM subjects su
        WHERE su.config ? 'marking'
        ORDER BY su.level_code, su.slug`,
    ),
  );
  return Object.assign({ "SKILL.md": examiner }, ...rows.map(referenceFiles));
}

const entry = async (): Promise<Skill> => skillEntry(NAME, await files());

const source: SkillSource = {
  async list() {
    return { skills: [await entry()] };
  },
  // An unknown address answers undefined, which the SDK turns into -32602.
  async get(uri) {
    return uri === URI ? entry() : undefined;
  },
  // The exact text the digest in the listing was worked out from.
  async read(uri): Promise<SkillReadResult | undefined> {
    const prefix = URI.slice(0, -"SKILL.md".length);
    if (!uri.startsWith(prefix)) return undefined;
    const all = await files();
    const name = uri.slice(prefix.length);
    return Object.hasOwn(all, name) ? { text: all[name]!, mimeType: "text/markdown" } : undefined;
  },
};

// Holds no request data, so one instance serves every request. Private and not
// reused, so changed rules show on the next call.
export const skills = new SkillsExtension({ source, cacheHint: { ttlMs: 0, cacheScope: "private" } });
