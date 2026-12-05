import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { authHeader, readReply } from "./mcp";

// Hosts decide when to ask the user before a call from these hints, so a
// wrong or missing hint is a safety bug, not a style issue. This test reads
// them the way a client does, from tools/list.
async function listTools() {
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
  const reply = (await readReply(res)) as unknown as {
    result: { tools: { name: string; title?: string; outputSchema?: unknown; annotations?: Record<string, boolean> }[] };
  };
  return new Map(reply.result.tools.map((t) => [t.name, t]));
}

describe("tool annotations", () => {
  it("marks the read tools read-only and delete_note destructive", async () => {
    const tools = await listTools();
    expect([...tools.keys()].sort()).toEqual(["create_note", "delete_note", "get_note", "list_company_members", "list_notes"]);

    for (const name of ["list_notes", "get_note", "list_company_members"]) {
      expect(tools.get(name)?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    expect(tools.get("create_note")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    });
    expect(tools.get("delete_note")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    });

    // Every tool has a title and an output schema, so its structured content can be checked.
    for (const tool of tools.values()) {
      expect(tool.title, `${tool.name} has a title`).toBeTruthy();
      expect(tool.outputSchema, `${tool.name} has an output schema`).toBeTruthy();
      expect(tool.annotations?.openWorldHint, `${tool.name} stays inside Stockroom's own data`).toBe(false);
    }
  });
});
