import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { allIconsFor } from "../drawing/library";
import { findSlo, wantsDrawing, wantsFlowchart } from "../packet";
import { filterInputs, LEVELS } from "../progress";
import { readScope, scopeAppTool } from "../scope";
import { phaseOf, readDrawing, saveDrawing } from "../slo-drawings";
import { getTenant } from "../tenant";
import { drawingSchema, sentBack } from "./draw-visual";
import { databaseUnavailable, toolError } from "./errors";
import { subjectInput } from "./inputs";

// Puts the assistant's own drawing on the SLO card that explain_slo opened, so the
// student sees one picture in one place. It has no card of its own.

const slo = z.string().trim().regex(/^[A-Za-z0-9.-]{1,20}$/).describe("The SLO number on the card, such as 9.3.3.");
const level = z.enum(LEVELS).optional().describe("ssc or hssc, when the card was opened with a level.");

export const openedAt = z.iso.datetime().describe("When the card opened.");

export function registerDrawForSlo(server: McpServer): void {
  server.registerTool(
    "draw_for_slo",
    {
      title: "Draw on the SLO card",
      description:
        "Puts an interactive drawing on an SLO card that is already open in the chat, in its place for a picture, with no second card. The picture is described with controls, formulas and shapes, for the SLO it belongs to. " +
        "The picture is checked with every control at both ends first, and any mistake comes back as a list to correct. The drawing is kept for a week for this student only.",
      inputSchema: drawingSchema.extend({ subject: subjectInput, slo, level }),
      outputSchema: z.object({ drawn: z.boolean(), title: z.string() }),
      // It replaces the student's last drawing of the same SLO, and nothing else.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      scopeChallenge: readScope(),
    },
    async ({ subject, slo: code, level: asked, ...visual }) => {
      if (JSON.stringify(visual).length > 60_000) return toolError("The student has not seen this drawing, because it is too large. Use fewer shapes and shorter formulas, then call draw_for_slo again.");
      const tenant = getTenant();
      try {
        const saved = await forTenant(tenant, async (c) => {
          const rows = await findSlo(c, subject, code, asked ?? null);
          if (rows.length !== 1 || !wantsDrawing(rows[0]!)) return null;
          const wrong = sentBack(visual, "draw_for_slo", wantsFlowchart(rows[0]!));
          if (wrong) return wrong;
          return saveDrawing(c, tenant, { subject, slo: rows[0]!.code, level: rows[0]!.level_code }, visual, "assistant");
        });
        if (saved === null) return toolError(`The card of SLO ${code} takes no drawing. If the student asked for one, call draw_visual instead.`);
        if (typeof saved === "object") return saved;
        return {
          content: [
            {
              type: "text",
              text: saved
                ? `"${visual.title}" is on the SLO card, where the student can move it. Slate checked that it works, not that its facts are right. Write the explanation now, and don't draw it again. If this app shows no card, explain the idea in words.`
                : "The card already shows a small drawing of Slate's own, so this one wasn't used. Don't draw it again. Write the explanation now.",
            },
          ],
          structuredContent: { drawn: saved, title: visual.title },
        };
      } catch (err) {
        return databaseUnavailable("draw_for_slo", err);
      }
    },
  );
}

// The card's own tool, hidden from the model: is there a drawing for me yet?
export function registerSloDrawing(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "slo_drawing",
    {
      title: "Get the drawing for an SLO card",
      description: "Returns the drawing sent to an SLO card since it opened, or says whether to wait for one. For the SLO card.",
      inputSchema: z.strictObject({ subject: filterInputs.subject.unwrap(), slo, level, opened_at: openedAt }),
      outputSchema: z.object({
        phase: z.enum(["wait", "draw", "old"]).describe("With no drawing: wait for the assistant, draw one now, or leave an old card as it is."),
        visual: z.record(z.string(), z.unknown()).nullable(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ subject, slo: code, level: asked, opened_at }) => {
      const tenant = getTenant();
      try {
        const visual = await forTenant(tenant, (c) => readDrawing(c, tenant, { subject, slo: code, level: asked }, opened_at));
        return {
          content: [{ type: "text", text: visual ? `"${visual.title}" is ready.` : "No drawing yet." }],
          structuredContent: { phase: phaseOf(opened_at), visual: visual as Record<string, unknown> | null },
          _meta: { "slate/icons": visual ? await allIconsFor(visual) : {} },
        };
      } catch (err) {
        return databaseUnavailable("slo_drawing", err);
      }
    },
  );
  scopeAppTool(tool, readScope());
}
