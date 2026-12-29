import { env } from "cloudflare:workers";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { allIconsFor } from "../drawing/library";
import { drawSlo, type DrawEnv } from "../draw";
import { errorType } from "../observability";
import { findSlo, wantsDrawing, wantsFlowchart, type PacketRow } from "../packet";
import { filterInputs, LEVELS } from "../progress";
import { readScope, scopeAppTool } from "../scope";
import { phaseOf, readDrawing, saveDrawing } from "../slo-drawings";
import { getTenant } from "../tenant";
import { openedAt } from "./draw-for-slo";
import { databaseUnavailable, toolError } from "./errors";

// The SLO card's own tool, hidden from the model: the card calls it when the chat's
// assistant has sent no drawing in time, so there is still something to see.
// Only the SLO and its approved passages go to Slate's model, nothing about the student.

export const DRAWINGS_A_DAY = 40;

const inputSchema = z.strictObject({
  subject: filterInputs.subject.unwrap().describe("The subject's short name in lower case."),
  slo: z.string().trim().regex(/^[A-Za-z0-9.-]{1,20}$/).describe("The SLO number."),
  level: z.enum(LEVELS).optional(),
  opened_at: openedAt,
});

const outputSchema = z.object({
  drawn: z.boolean().describe("False when no drawing suits this SLO, or none passed the checks."),
  visual: z.record(z.string(), z.unknown()).nullable(),
});

export function registerDrawSlo(server: McpServer): void {
  const tool = registerAppTool(
    server,
    "draw_slo",
    {
      title: "Draw an SLO",
      description: "Draws one small interactive picture of a syllabus point from its approved book passages, for the SLO card.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ subject, slo, level, opened_at }) => {
      // Opening a chat again opens its cards again. Those draw nothing new.
      if (phaseOf(opened_at) === "old") return toolError("This card was opened earlier, so nothing new was drawn.");
      const tenant = getTenant();
      let row: PacketRow | undefined;
      try {
        row = await forTenant(tenant, async (c) => {
          const rows = await findSlo(c, subject, slo, level ?? null);
          if (rows.length !== 1 || !wantsDrawing(rows[0]!) || !rows[0]!.body?.passages?.length) return undefined;
          const { rowCount } = await c.query(
            `INSERT INTO usage_counters (org_id, user_id, kind, window_start) VALUES ($1, $2, 'draw', date_trunc('day', now()))
             ON CONFLICT (org_id, user_id, kind, window_start) DO UPDATE SET calls = usage_counters.calls + 1 WHERE usage_counters.calls < $3`,
            [tenant.orgId, tenant.userId, DRAWINGS_A_DAY],
          );
          return rowCount === 1 ? rows[0] : undefined;
        });
      } catch (err) {
        return databaseUnavailable("draw_slo", err);
      }
      if (!row) return toolError("There is no drawing for this SLO now.");

      const started = Date.now();
      const log = (more: Record<string, unknown>) => console.log(JSON.stringify({ event: "draw_slo", slo: row.code, ms: Date.now() - started, ...more }));
      try {
        const { visual, tries, why } = await drawSlo(env as unknown as DrawEnv, row, row.body!.passages!.map((p) => p.text), wantsFlowchart(row));
        log({ drawn: visual !== null, tries, why: why?.slice(0, 200) ?? null });
        if (visual) {
          // The assistant's drawing may have arrived while this one was being made.
          const at = { subject, slo: row.code, level: row.level_code };
          const theirs = await forTenant(tenant, async (c) => ((await saveDrawing(c, tenant, at, visual, "slate", opened_at)) ? null : readDrawing(c, tenant, at, opened_at)));
          if (theirs) return { content: [{ type: "text", text: `"${theirs.title}" is ready.` }], structuredContent: { drawn: true, visual: theirs as Record<string, unknown> }, _meta: { "slate/icons": await allIconsFor(theirs) } };
        }
        return {
          content: [{ type: "text", text: visual ? `Drew "${visual.title}".` : "No drawing suits this SLO." }],
          structuredContent: { drawn: visual !== null, visual: visual as Record<string, unknown> | null },
        };
      } catch (err) {
        // Out of the day's free allowance, too slow, or out of reach.
        log({ drawn: false, error: errorType(err) });
        return toolError("The drawing couldn't be made just now.");
      }
    },
  );
  scopeAppTool(tool, readScope());
}
