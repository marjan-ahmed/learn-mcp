import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

// ⚠️ A deliberately BAD version of create_note, kept only for comparison with
// src/tools/create-note.ts (see TOOL-DESIGN.md). It is NOT registered in
// server.ts, so no client ever sees it. Don't copy anything from this file.

export function registerBadSave(server: McpServer): void {
  server.registerTool(
    // Vague name: save what? A note, a file, a setting? Nothing a sales rep
    // would say ("note", "account", "customer") appears in it.
    "save",
    {
      // No title, no description, no annotations, no output schema.
      // `any` on purpose: a loose schema is the point of this example.
      inputSchema: z.object({ data: z.any() }),
    },
    async ({ data }) => {
      // No validation: whatever arrives is stored, under a key nobody can
      // list or look up later, and a KV failure throws straight to the client.
      await env.NOTES.put(String(Date.now()), JSON.stringify(data));
      // A bare "ok": no ID, so the model can't read or delete what it saved.
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
