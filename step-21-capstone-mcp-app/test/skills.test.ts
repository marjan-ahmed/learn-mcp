import { afterAll, beforeAll, describe, expect, it } from "vitest";
import chemistry from "../content/ssc/chemistry/subject.json";
import { signAccessToken, createTestUser } from "./auth";
import { ORG_CLAIM } from "../src/auth/claims";
import { rpc, useToken } from "./mcp";
import { requireDatabase, withOwner } from "./neon";

// The examiner skill, read the way a client reads it: listed, its files
// fetched, and each digest checked against the text.

const URI = "skill://akueb-examiner/SKILL.md";
const DRAWING = "skill://concept-drawings/SKILL.md";
const FORMULA = "skill://specimen-formula/SKILL.md";
const FOLDER = "skill://akueb-examiner/references/hssc-made-up-skill/";
const remove = () => withOwner((c) => c.query("DELETE FROM subjects WHERE slug = 'made-up-skill'"));
const read = async (uri: string) => rpc("resources/read", { uri }, uri);

beforeAll(async () => {
  requireDatabase();
  await remove();
  // A subject made only of data: its files must appear with no new code.
  await withOwner((c) =>
    c.query("INSERT INTO subjects (level_code, slug, name, config) VALUES ('hssc', 'made-up-skill', 'Made Up', $1)", [JSON.stringify({ marking: chemistry.marking, command_words: chemistry.command_words })]),
  );
  const user = await createTestUser();
  useToken(await signAccessToken({ sub: user.userId, [ORG_CLAIM]: user.orgId, scope: "mcp:read" }));
});
afterAll(remove);

describe("the examiner skill", () => {
  it("is declared and listed with every subject's files, and never shared by a cache", async () => {
    expect((await rpc("server/discover", {})).result.capabilities.extensions["io.modelcontextprotocol/skills"]).toBeDefined();
    const { result } = await rpc("skills/list", {});
    expect(result.cacheScope).toBe("private");
    expect(result.skills.map((s: { uri: string }) => s.uri)).toEqual([URI, DRAWING, FORMULA]);
    const files = result.skills[0].resources.map((r: { uri: string }) => r.uri);
    expect(files).toEqual(expect.arrayContaining([URI, ...["marking-rules", "traps", "command-words", "slo-code-map"].map((f) => `${FOLDER}${f}.md`)]));
  });

  it("serves each file exactly as listed", async () => {
    const { skill } = (await rpc("skills/get", { uri: URI })).result;
    for (const file of skill.resources.filter((r: { uri: string }) => r.uri === URI || r.uri.startsWith(FOLDER)) as { uri: string; digest: string }[]) {
      const { text } = (await read(file.uri)).result.contents[0];
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      expect(`sha256:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")}`, file.uri).toBe(file.digest);
    }
    const rules = (await read(`${FOLDER}marking-rules.md`)).result.contents[0].text;
    for (const r of chemistry.marking.rules) expect(rules).toContain(r.text);
  });

  it("serves the drawing skill exactly as listed, with its licence, and names only tools that exist", async () => {
    const { skill } = (await rpc("skills/get", { uri: DRAWING })).result;
    expect(skill.resources.map((r: { uri: string }) => r.uri)).toEqual(expect.arrayContaining([DRAWING, "skill://concept-drawings/LICENSE.md"]));
    for (const file of skill.resources as { uri: string; digest: string }[]) {
      const { text } = (await read(file.uri)).result.contents[0];
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      expect(`sha256:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")}`, file.uri).toBe(file.digest);
    }
    const text: string = (await read(DRAWING)).result.contents[0].text;
    const tools = ((await rpc("tools/list", {})).result.tools as { name: string }[]).map((t) => t.name);
    for (const [, n] of text.matchAll(/`((?:draw|drawing)_[a-z]+)`/g)) expect(tools).toContain(n);
    expect((await read("skill://concept-drawings/missing.md")).error).toBeDefined();
  });

  it("serves the specimen-formula skill exactly as listed, names only tools that exist, and quotes no paper", async () => {
    const { skill } = (await rpc("skills/get", { uri: FORMULA })).result;
    const files = (skill.resources as { uri: string; digest: string }[]).map((r) => r.uri);
    expect(files).toEqual(expect.arrayContaining([FORMULA, ...["formula", "wrong-options", "difficulty", "written-questions"].map((f) => `skill://specimen-formula/references/${f}.md`)]));
    for (const file of skill.resources as { uri: string; digest: string }[]) {
      const { text } = (await read(file.uri)).result.contents[0];
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      expect(`sha256:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")}`, file.uri).toBe(file.digest);
    }
    const text: string = (await read(FORMULA)).result.contents[0].text;
    const tools = ((await rpc("tools/list", {})).result.tools as { name: string }[]).map((t) => t.name);
    const named = [...text.matchAll(/`((?:practice|mock|show|check|explain|find|list|search)_[a-z_]+)`/g)].map((m) => m[1]!);
    expect(named).toEqual(expect.arrayContaining(["practice_question", "mock_paper", "show_test"]));
    for (const n of named) expect(tools).toContain(n);
    for (const level of ["recall", "understand", "apply"]) expect(text).toContain(`**${level}**`);
    expect(text).toContain("blind");
    expect((await read("skill://specimen-formula/missing.md")).error).toBeDefined();
  });

  it("refuses another skill or a file it doesn't have", async () => {
    expect((await rpc("skills/get", { uri: "skill://other/SKILL.md" })).error.code).toBe(-32602);
    for (const uri of [`${FOLDER}missing.md`, "skill://akueb-examiner/../x/SKILL.md"]) expect((await read(uri)).error, uri).toBeDefined();
  });

  it("names no subject, and only tools and settings that exist", async () => {
    const text: string = (await read(URI)).result.contents[0].text;
    expect(text).not.toMatch(/chemi|physic|biolog/i);
    const tools = (await rpc("tools/list", {})).result.tools as { name: string }[];
    const names = [...text.matchAll(/`([a-z]+_[a-z_]+)`/g)].map((m) => m[1]!).filter((n) => n !== "off_target");
    expect(names).toContain("check_answer");
    for (const n of names) expect(tools.map((t) => t.name)).toContain(n);
  });
});
