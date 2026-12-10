import { SkillsExtension, skillEntry, type Skill, type SkillReadResult, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import { getPlaybook, renderPlaybookSkill } from "../playbook";
import { getTenant } from "../tenant";
// Wrangler imports .md files as text (the "rules" entry in wrangler.jsonc), so
// each skill ships inside the Worker, next to the tools it describes. A Worker
// has no disk to read at run time, and a skill can't drift from the code that
// was deployed with it.
import reviewSkill from "./monthly-sales-review/SKILL.md";
import reviewToolsAndWidgets from "./monthly-sales-review/references/tools-and-widgets.md";

// Skills over MCP (the extension io.modelcontextprotocol/skills), served by the
// SDK's SkillsExtension. What the SDK does for us: it declares the capability,
// answers skills/list and skills/get, serves every skill file through the
// ordinary resources/read, rejects a listing entry that breaks the spec, and
// adds ttlMs and cacheScope to every result.
// What we still decide, and so write here: which skills exist, which of them
// each caller may see, what each file says, and how the answers may be cached.

// A skill is a folder: its name is the folder's name, and the folder is
// versioned by `metadata.version` in SKILL.md (the extension has no version
// field of its own; clients notice a change from the file digests).

// 1. The shared skill: the same for every company. It holds no company's data;
//    it only says how to use the company-scoped tools. Built once per isolate,
//    because its files are part of the deployed code.
const REVIEW_SKILL = "monthly-sales-review";
const REVIEW_FILES: Record<string, string> = {
  "SKILL.md": reviewSkill,
  "references/tools-and-widgets.md": reviewToolsAndWidgets,
};
let reviewEntry: Promise<Skill> | undefined;
function getReviewEntry(): Promise<Skill> {
  return (reviewEntry ??= skillEntry(REVIEW_SKILL, REVIEW_FILES));
}

// 2. The company skill: built on each request from the caller's own playbook in
//    Neon. Its address is the same for every company, because it carries no
//    company ID: WHICH playbook you get is decided by your verified token
//    (getTenant), never by anything in the request. So another company's
//    playbook can't be named, guessed or requested.
const PLAYBOOK_SKILL = "company-playbook";
const PLAYBOOK_URI = `skill://${PLAYBOOK_SKILL}/SKILL.md`;

async function playbookText(): Promise<string> {
  return renderPlaybookSkill(await getPlaybook(getTenant()));
}
// The digest and size are worked out from the very text that resources/read
// returns, so when the playbook changes, the digest changes with it.
async function playbookEntry(text: string): Promise<Skill> {
  return skillEntry(PLAYBOOK_SKILL, { "SKILL.md": text });
}

// Which skill a caller may see: the shared one, plus the playbook of the
// company in their own token. Both are listed to every signed-in caller.
const source: SkillSource = {
  async list() {
    return { skills: [await getReviewEntry(), await playbookEntry(await playbookText())] };
  },

  // Any skill we serve, listed or not. An unknown address answers undefined,
  // which the SDK turns into the spec's -32602 (Invalid params).
  async get(uri) {
    const review = await getReviewEntry();
    if (uri === review.uri) return review;
    if (uri === PLAYBOOK_URI) return playbookEntry(await playbookText());
    return undefined;
  },

  // One file of one skill, as the exact text the digest was computed from.
  async read(uri): Promise<SkillReadResult | undefined> {
    if (uri === PLAYBOOK_URI) return { text: await playbookText(), mimeType: "text/markdown" };

    const entry = await getReviewEntry();
    const known = entry.resources === "dynamic" ? [] : entry.resources.map((r) => r.uri);
    if (!known.includes(uri)) return undefined;
    const prefix = entry.uri.slice(0, entry.uri.length - "SKILL.md".length);
    const text = REVIEW_FILES[uri.slice(prefix.length)];
    return text === undefined ? undefined : { text, mimeType: "text/markdown" };
  },
};

// One extension instance serves every request: it holds no request data.
// createServer() attaches it to each new McpServer before the server connects.
export const skills = new SkillsExtension({
  source,
  // Private on everything: the list depends on who is asking (the playbook is
  // the caller's company's own), and a private answer is never handed to a
  // different sign-in by a shared cache. ttlMs 0 means a client asks again
  // instead of reusing it, so a changed playbook shows up on the next call.
  // (These are also the SDK defaults, written out so the choice is visible.)
  cacheHint: { ttlMs: 0, cacheScope: "private" },
});
