import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { authHeader, readReply } from "./mcp";

// Anthropic's and OpenAI's directory rules say a tool's description may state what
// the tool does, but may not give the model instructions: about its own behaviour,
// about other tools, or pointing at outside instruction sources. A reviewer reads
// tools/list, so this test reads it the same way and fails on any description (the
// tool's, and every parameter and result field inside its schemas) that names another
// tool or speaks to the model or the user. Routing is done by the tool's name, its
// schema and a plain statement of what it does, not by telling the model what to call.
type Schema = { description?: string; properties?: Record<string, Schema>; items?: Schema; anyOf?: Schema[]; oneOf?: Schema[]; allOf?: Schema[] };
type Tool = { name: string; title?: string; _meta?: { ui?: { resourceUri?: string; visibility?: string[] } }; description?: string; inputSchema?: Schema; outputSchema?: Schema };

async function listTools(): Promise<Tool[]> {
  const res = await exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/list",
        ...authHeader(),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1" },
          },
        },
      }),
    }),
  );
  return ((await readReply(res)) as unknown as { result: { tools: Tool[] } }).result.tools;
}

// Every description string under a schema, with where it was found.
function descriptions(schema: Schema | undefined, where: string, out: { where: string; text: string }[]): void {
  if (!schema || typeof schema !== "object") return;
  if (typeof schema.description === "string") out.push({ where, text: schema.description });
  for (const [key, child] of Object.entries(schema.properties ?? {})) descriptions(child, `${where}.${key}`, out);
  descriptions(schema.items, `${where}[]`, out);
  for (const group of [schema.anyOf, schema.oneOf, schema.allOf]) for (const child of group ?? []) descriptions(child, where, out);
}

// Phrases that speak to the model or the user, or choose between tools. Plain facts
// such as "never takes card details" or "never a company ID" are statements about the
// tool, so the words "never" and "always" are not on this list.
const INSTRUCTION = /\b(tell the user|ask the user|tell them|ask them|you (must|should|can|may|need)|use it|use this|call it|call this|call again|prefer |rather than|follow (its|the|this)|pass (this|it) to|do not guess|don't guess|quote the)\b/i;

describe("tool descriptions in the directory", () => {
  it("lists every tool with a description, and none of them names another tool or instructs the model", async () => {
    const tools = await listTools();
    expect(tools.length).toBeGreaterThanOrEqual(2);
    const names = tools.map((t) => t.name);
    const problems: string[] = [];
    for (const tool of tools) {
      const found: { where: string; text: string }[] = [];
      if (tool.description) found.push({ where: tool.name, text: tool.description });
      else problems.push(`${tool.name}: no description`);
      descriptions(tool.inputSchema, `${tool.name}.input`, found);
      descriptions(tool.outputSchema, `${tool.name}.output`, found);
      for (const { where, text } of found) {
        const other = names.filter((n) => n !== tool.name && new RegExp(`\\b${n}\\b`).test(text));
        if (other.length) problems.push(`${where} names ${other.join(", ")}: "${text.slice(0, 90)}"`);
        const own = text.match(INSTRUCTION);
        if (own) problems.push(`${where} says "${own[0]}": "${text.slice(0, 90)}"`);
      }
    }
    expect(problems).toEqual([]);
  });

  // The intent eval (scripts/intent-eval.ts) reads this file. After changing a
  // description, run this test with -u and then npm run eval:intents.
  it("are the ones the intent eval was run on", async () => {
    const seen = (await listTools())
      .filter((t) => t._meta?.ui?.visibility?.includes("model") ?? true)
      // A page's address changes with its bytes (src/ui/widgets.ts), so its stamp is left out.
      // Off on the live server (cloudflare.config.ts), so students' apps never list it.
      .filter((t) => t.name !== "stored_paper")
      .map((t) => ({ name: t.name, title: t.title, description: t.description, inputs: Object.keys(t.inputSchema?.properties ?? {}), page: t._meta?.ui?.resourceUri?.replace(/-[0-9a-f]{8}\.html$/, ".html") ?? null }));
    await expect(`${JSON.stringify(seen, null, 2)}\n`).toMatchFileSnapshot("../evals/tools.json");
  });
});
