import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { openKey } from "../live-key";
import { readScope, scopeAppTool } from "../scope";
import { getTenant } from "../tenant";
import { toolError } from "./errors";

// The test card's own tool, hidden from the model: opens the sealed key of a
// question or test the assistant wrote (src/live-key.ts), once the student has
// finished. Only the person the test was made for can open it, and only for that
// test. Its text says nothing about the answers, in case a host shows it.

export function registerRevealAnswers(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "reveal_answers",
    {
      title: "Open the answers of a finished test",
      description: "For the test card, after the student has finished: opens the sealed answers of the questions on it, so the card can mark them and explain each one.",
      inputSchema: z.strictObject({
        test_id: z.uuid(),
        sealed: z.string().min(16).max(60000),
      }),
      outputSchema: z.object({
        questions: z.array(
          z.object({
            number: z.number(),
            correct: z.string().nullable(),
            working: z.string().nullable(),
            why_wrong: z.array(z.string().nullable()),
            points: z.array(z.string()),
            quote: z.string(),
          }),
        ),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ test_id, sealed }) => {
      const keys = await openKey(env.CONFIRM_STATE_KEY, getTenant(), test_id, sealed);
      if (!keys) return toolError("These answers can't be opened: the test is for someone else, was changed, or is more than a week old. Ask for a new question.");
      return {
        content: [{ type: "text", text: "The card has opened the answers of the finished test." }],
        structuredContent: { questions: keys.map((k, i) => ({ number: i + 1, ...k })) },
      };
    },
  );
  scopeAppTool(tool, readScope());
}
