import { describe, expect, it } from "vitest";
import { rpc } from "./mcp";
import { PANEL_NAMES, PERIOD_PRESETS } from "../src/sales/dashboard-schema";

// Skills over MCP, read the way a client reads it: skills/list for the
// catalogue, skills/get for one entry, resources/read for the files, and the
// digests checked against the bytes. None of this touches the sales database.

const REVIEW_URI = "skill://monthly-sales-review/SKILL.md";
const REFERENCE_URI = "skill://monthly-sales-review/references/tools-and-widgets.md";

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return "sha256:" + [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

describe("Skills over MCP", () => {
  it("declares the extension and the resources capability", async () => {
    const reply = await rpc("server/discover", {});
    expect(reply.result.capabilities.resources).toBeDefined();
    expect(reply.result.capabilities.extensions["io.modelcontextprotocol/skills"]).toBeDefined();
  });

  it("lists the shared skill with a manifest, and marks the answer private", async () => {
    const reply = await rpc("skills/list", {});
    expect(reply.result.resultType).toBe("complete");
    expect(reply.result.cacheScope).toBe("private");
    expect(reply.result.ttlMs).toBe(0);
    const skill = reply.result.skills.find((s: { uri: string }) => s.uri === REVIEW_URI);
    expect(skill.frontmatter.name).toBe("monthly-sales-review");
    expect(skill.frontmatter.description).toMatch(/monthly/i);
    expect(skill.resources.map((r: { uri: string }) => r.uri).sort()).toEqual([REFERENCE_URI, REVIEW_URI].sort());
  });

  it("answers skills/get with the same entry, and refuses an unknown skill", async () => {
    const listed = (await rpc("skills/list", {})).result.skills.find((s: { uri: string }) => s.uri === REVIEW_URI);
    const got = await rpc("skills/get", { uri: REVIEW_URI });
    expect(got.result.skill).toEqual(listed);
    expect(got.result.cacheScope).toBe("private");

    const unknown = await rpc("skills/get", { uri: "skill://no-such-skill/SKILL.md" });
    expect(unknown.error.code).toBe(-32602);
  });

  it("serves every file through resources/read, and each matches its published digest and size", async () => {
    const entry = (await rpc("skills/get", { uri: REVIEW_URI })).result.skill;
    for (const file of entry.resources as { uri: string; digest: string; size: number }[]) {
      const read = await rpc("resources/read", { uri: file.uri }, file.uri);
      const [item] = read.result.contents;
      expect(item.uri).toBe(file.uri);
      expect(item.mimeType).toBe("text/markdown");
      expect(await sha256(item.text), file.uri).toBe(file.digest);
      expect(new TextEncoder().encode(item.text).length, file.uri).toBe(file.size);
    }
  });

  it("starts SKILL.md with the name and description a client checks against the listing", async () => {
    const read = await rpc("resources/read", { uri: REVIEW_URI }, REVIEW_URI);
    const text: string = read.result.contents[0].text;
    expect(text.startsWith("---\nname: monthly-sales-review\n")).toBe(true);
    expect(text).toMatch(/^description: .+/m);
  });

  it("refuses a file the skill doesn't have, and a way out of the skill's folder", async () => {
    for (const uri of ["skill://monthly-sales-review/references/missing.md", "skill://monthly-sales-review/../other/SKILL.md"]) {
      const read = await rpc("resources/read", { uri }, uri);
      expect(read.error, uri).toBeDefined();
      expect(read.result, uri).toBeUndefined();
    }
  });

  it("names only tools and dashboard panels that exist, so the skill can't send the model to one the server lacks", async () => {
    const tools = new Set((await rpc("tools/list", {})).result.tools.map((t: { name: string }) => t.name));
    // Step 19: the skill also names show_sales_dashboard's panels; each must be a real one.
    for (const panel of PANEL_NAMES) tools.add(panel);
    // Step 19: the dashboard's named periods are real values too.
    for (const preset of PERIOD_PRESETS) tools.add(preset);
    const read = await rpc("resources/read", { uri: REVIEW_URI }, REVIEW_URI);
    const text: string = read.result.contents[0].text;
    const mentioned = [...new Set([...text.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!))].filter((n) => n.includes("_") && !["group_by", "customer_id", "product_id", "sales_threshold", "fiscal_year_start_month", "nextCursor", "compare_to_previous"].includes(n));
    expect(mentioned.length).toBeGreaterThan(0);
    for (const name of mentioned) expect(tools.has(name), name).toBe(true);
  });
});
