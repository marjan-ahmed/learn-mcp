import type { Client } from "pg";

export type PlanId = "free" | "monthly" | "tutor_seats";
export type PaidPlan = Exclude<PlanId, "free">;
export type Plan = { plan: PlanId; name: string; price_paisa: number; days: number | null; calls_per_day: number; all_chapters: boolean };

export async function planRow(c: Client, plan: PlanId): Promise<Plan> {
  const row = (await c.query<Plan>("SELECT plan, name, price_paisa, days, calls_per_day, all_chapters FROM plans WHERE plan = $1", [plan])).rows[0];
  if (!row) throw new Error(`The plans table has no row for ${plan}`);
  return row;
}

// The org's plan right now: its running pass, or Free. paid_until covers passes
// that start when this one ends.
export async function currentPlan(c: Client, orgId: string): Promise<Plan & { paid_until: string | null }> {
  const { rows } = await c.query<{ plan: PlanId; paid_until: Date }>(
    `SELECT plan, (SELECT max(ends_at) FROM org_passes WHERE org_id = $1 AND revoked_at IS NULL) AS paid_until
       FROM org_passes
      WHERE org_id = $1 AND revoked_at IS NULL AND now() >= starts_at AND now() < ends_at
      ORDER BY ends_at LIMIT 1`,
    [orgId],
  );
  const pass = rows[0];
  return { ...(await planRow(c, pass?.plan ?? "free")), paid_until: pass ? new Date(pass.paid_until).toISOString() : null };
}

export const rupees = (paisa: number) => `Rs ${(paisa / 100).toLocaleString("en-US")}`;
export const dateOf = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Karachi" });
export const planLine = (p: Plan) => `${p.name}: ${rupees(p.price_paisa)} for ${p.days} days, ${p.calls_per_day} calls a day, every chapter Slate has loaded`;
