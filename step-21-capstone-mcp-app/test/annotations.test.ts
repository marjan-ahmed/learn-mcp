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
    result: { tools: { name: string; title?: string; description?: string; inputSchema?: { properties?: object }; outputSchema?: unknown; annotations?: Record<string, boolean> }[] };
  };
  return new Map(reply.result.tools.map((t) => [t.name, t]));
}

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

describe("tool annotations", () => {
  it("gives every tool the right hints, a title and an output schema", async () => {
    const tools = await listTools();
    const hints = Object.fromEntries([...tools].map(([name, t]) => [name, t.annotations]));
    expect(hints).toEqual({
      explain_slo: READ,
      get_my_profile: READ,
      set_my_profile: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      find_slo: READ,
      list_slos: READ,
      search_books: READ,
      drawing_guide: READ,
      draw_visual: READ,
      // Keeps the drawing for the card.
      draw_for_slo: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      slo_drawing: READ,
      draw_slo: READ,
      // Keeps a practice state, once per test.
      reveal_answers: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      save_practice: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      save_answers: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      practice_question: READ,
      // Saves a mark.
      check_answer: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      // A fresh plan each time, and a fresh draw of stored questions.
      mock_paper: { ...READ, idempotentHint: false },
      stored_paper: { ...READ, idempotentHint: false },
      show_test: READ,
      // Saves the MCQ marks, once per paper.
      mark_paper: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      revision_plan: READ,
      today: READ,
      my_progress: READ,
      my_mistakes: READ,
      // It deletes records for good, so a host should ask first.
      delete_my_data: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      // It can record a payment Safepay has confirmed.
      get_my_plan: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      // It makes a payment link. The person pays on the page, or not.
      upgrade_plan: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      redeem_seat_code: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    });
    for (const tool of tools.values()) {
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.outputSchema, tool.name).toBeTruthy();
    }
  });

  it("lets no tool take an org or user ID", async () => {
    for (const tool of (await listTools()).values()) {
      for (const field of Object.keys(tool.inputSchema?.properties ?? {})) {
        expect(field, tool.name).not.toMatch(/org|user_?id|tenant|group|role_of/i);
      }
    }
  });
});
