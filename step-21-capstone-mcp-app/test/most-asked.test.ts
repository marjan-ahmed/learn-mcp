import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth/claims";
import { createTestUser, signAccessToken, type TestUser } from "./auth";
import { callTool, useToken } from "./mcp";
import { deleteRowsOf, givePass, requireDatabase, withOwner } from "./neon";

// How often past papers asked an SLO's ideas, on a made-up subject.

const SUBJECT = "made-up-asked";
let ann: TestUser;

const removeSubject = () => withOwner((c) => c.query("DELETE FROM subjects WHERE slug = $1", [SUBJECT]));

beforeAll(async () => {
  requireDatabase();
  await removeSubject();
  await withOwner(async (c) => {
    const id = async (sql: string, values: unknown[]) => (await c.query<{ id: number }>(sql, values)).rows[0]!.id;
    const subject = await id("INSERT INTO subjects (level_code, slug, name, config) VALUES ('hssc', $1, 'Made Up', '{}') RETURNING subject_id AS id", [SUBJECT]);
    const topic = await id("INSERT INTO topics (subject_id, grade, number, title, free) VALUES ($1, 11, 1, 'Widgets', true) RETURNING topic_id AS id", [subject]);
    const subtopic = await id("INSERT INTO subtopics (topic_id, number, title) VALUES ($1, 1, 'Widgets') RETURNING subtopic_id AS id", [topic]);
    const slos: Record<string, number> = {};
    for (const code of ["1.1.1", "1.1.2", "1.1.3"]) {
      slos[code] = await id("INSERT INTO slos (subtopic_id, code, text, command_word, level) VALUES ($1, $2, 'A widget line.', 'define', 'remember') RETURNING slo_id AS id", [subtopic, code]);
    }
    const idea = async (slug: string, codes: string[], asked: [year: number, paper: number, question: string][]) => {
      const i = await id("INSERT INTO exam_ideas (topic_id, slug, title, trap) VALUES ($1, $2, 'What shape it is', 'Calls it square') RETURNING idea_id AS id", [topic, slug]);
      for (const code of codes) await c.query("INSERT INTO exam_idea_slos (idea_id, slo_id) VALUES ($1, $2)", [i, slos[code]]);
      for (const [year, paper, question] of asked) await c.query("INSERT INTO exam_idea_papers (idea_id, year, paper, question) VALUES ($1, $2, $3, $4)", [i, year, paper, question]);
    };
    // Slate explains only a subject it has a book for.
    const body = { passages: [{ text: "A widget is round.", citation: { book: "Made-up Book", chapter: "One", pages: "1" } }] };
    for (const code of ["1.1.1", "1.1.3"]) await c.query("INSERT INTO slo_packets (slo_id, coverage, body, tokens) VALUES ($1, 'full', $2, 12)", [slos[code], JSON.stringify(body)]);
    // Twice in 2024, and one question (2023, Paper II, 5) that tests both ideas.
    await idea("shape", ["1.1.1"], [[2023, 2, "5"], [2024, 1, "7"], [2024, 2, "1"], [2026, 1, "3"]]);
    await idea("colour", ["1.1.1", "1.1.2"], [[2023, 2, "5"]]);
  });
  ann = await createTestUser();
  await givePass(ann);
  useToken(await signAccessToken({ sub: ann.userId, [ORG_CLAIM]: ann.orgId, scope: "mcp:read mcp:write" }));
});

afterAll(async () => {
  await deleteRowsOf([ann]);
  await removeSubject();
});

describe("find_slo", () => {
  it("counts each past question once, gives the years newest first, and shows nothing where there is no record", async () => {
    const { structuredContent, content } = await callTool("find_slo", { subject: SUBJECT });
    const [first, second, third] = structuredContent.slos;
    expect(first.asked).toEqual({ times: 4, years: [2026, 2024, 2023], paper1: 2, paper2: 2, papers: 3 });
    expect(second.asked).toEqual({ times: 1, years: [2023], paper1: 0, paper2: 1, papers: 3 });
    expect(third).not.toHaveProperty("asked");
    expect(structuredContent.papers_counted).toEqual([2026, 2024, 2023]);

    const lines = content[0]!.text!.split("\n");
    expect(lines.find((l) => l.startsWith("- 1.1.1"))).toContain("came in 3 of the 3 past papers counted (2026, 2024, 2023): 2 MCQs in Paper I, 2 written questions or parts in Paper II");
    expect(lines.find((l) => l.startsWith("- 1.1.2"))).toContain("came in 1 of the 3 past papers counted (2023): 1 written question or part in Paper II");
    expect(lines.find((l) => l.startsWith("- 1.1.3"))).not.toContain("past papers counted");
    expect(content[0]!.text).toContain("never a prediction");
    // The usual mistake is for marking, and no paper's question number is given.
    expect(JSON.stringify(structuredContent)).not.toMatch(/square|question"/);
  });
});

describe("explain_slo", () => {
  it("gives the same count for the first line, and null where there is no record", async () => {
    const asked = await callTool("explain_slo", { subject: SUBJECT, slo: "1.1.1" });
    const line = "Came in 3 of the 3 past papers counted (2026, 2024, 2023): 2 MCQs in Paper I, 2 written questions or parts in Paper II";
    expect(asked.structuredContent.asked).toEqual({ ...{ times: 4, years: [2026, 2024, 2023], paper1: 2, paper2: 2, papers: 3 }, line });
    expect(asked.content[0]!.text).toContain(`"${line}."`);
    expect(asked.content[0]!.text).toContain("never a prediction");
    const none = await callTool("explain_slo", { subject: SUBJECT, slo: "1.1.3" });
    expect(none.structuredContent.asked).toBeNull();
    expect(none.content[0]!.text).not.toMatch(/past papers counted|asked \d|asked once/i);
  });
});
