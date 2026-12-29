import type { Client } from "pg";
import type { Visual } from "../widgets/shared/visual/types";
import type { Self } from "./db/tenant";

// The one drawing on a student's SLO card. The assistant sends it (draw_for_slo),
// the card asks for it (slo_drawing), and if none has come in time the card has
// Slate make a small one (draw_slo). It is in Neon for a week, under the person's
// own row-level security, so opening an old chat shows it and draws nothing.

export const WAIT_SECONDS = 40;
// After this a card is an old one, opened again.
export const OLD_SECONDS = 180;

export type Phase = "wait" | "draw" | "old";
export function phaseOf(openedAt: string, now = Date.now()): Phase {
  const age = (now - Date.parse(openedAt)) / 1000;
  return age < WAIT_SECONDS ? "wait" : age < OLD_SECONDS ? "draw" : "old";
}

export type Place = { subject: string; slo: string; level?: string };

// Only one made since the card opened: an earlier one belongs to an earlier card.
export async function readDrawing(c: Client, who: Self, at: Place, openedAt: string): Promise<Visual | null> {
  const { rows } = await c.query<{ visual: Visual }>(
    `SELECT visual FROM slo_drawings
      WHERE org_id = $1 AND user_id = $2 AND subject = $3 AND slo = $4 AND ($5::text IS NULL OR level = $5)
        AND drawn_at >= $6::timestamptz AND expires_at > now()
      ORDER BY drawn_at DESC LIMIT 1`,
    [who.orgId, who.userId, at.subject, at.slo, at.level ?? null, openedAt],
  );
  return rows[0]?.visual ?? null;
}

// Is there a drawing from the last minute, so from the answer being written now?
export async function justDrawn(c: Client, who: Self, subject: string): Promise<boolean> {
  const { rowCount } = await c.query("SELECT 1 FROM slo_drawings WHERE org_id = $1 AND user_id = $2 AND subject = $3 AND drawn_at > now() - interval '60 seconds' LIMIT 1", [who.orgId, who.userId, subject]);
  return rowCount === 1;
}

// False when the card already has the other kind, so the picture never changes
// under a student who is using it.
export async function saveDrawing(c: Client, who: Self, at: Required<Place>, visual: Visual, by: "assistant" | "slate", openedAt?: string): Promise<boolean> {
  await c.query("DELETE FROM slo_drawings WHERE org_id = $1 AND user_id = $2 AND expires_at <= now()", [who.orgId, who.userId]);
  const { rowCount } = await c.query(
    `INSERT INTO slo_drawings (org_id, user_id, subject, level, slo, made_by, visual) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (org_id, user_id, subject, level, slo) DO UPDATE
       SET made_by = excluded.made_by, visual = excluded.visual, drawn_at = now(), expires_at = excluded.expires_at
     WHERE slo_drawings.made_by = excluded.made_by OR slo_drawings.drawn_at < coalesce($8::timestamptz, now() - interval '${OLD_SECONDS} seconds')`,
    [who.orgId, who.userId, at.subject, at.level, at.slo, by, JSON.stringify(visual), openedAt ?? null],
  );
  return rowCount === 1;
}
