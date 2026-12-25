import { redactedMessage } from "./redact";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db/tenant";
import type { TenantContext } from "./tenant/context";
import { tenantKey } from "./tenant/names";

// A company's settings: the currency its sales are reported in, the month its
// fiscal year starts, the order total at which a sale needs attention, and
// (step 15) the monthly sales total that fires sales.threshold_reached.
//
// The Neon row is the source of truth, in the company's own database and under
// row-level security (db/neon/0009). Workers KV holds a short-lived copy under
// tenantKey(ctx, "settings"), so repeated reads don't hit Neon. An admin's
// update deletes that copy, so the next read sees the new values.
//
// No company row means the defaults below, so a new company works without a
// setup step. The same defaults fill a partial update's missing fields.

export const DEFAULT_SETTINGS = {
  currency: "USD",
  fiscal_year_start_month: 1,
  sales_threshold: 0,
  monthly_sales_threshold: 0,
} as const;

// What every reader and writer returns. The database's CHECK constraints say
// the same things; this schema is the single source for the tool's output and
// for checking a cached value before it is used.
export const SettingsSchema = z.object({
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, "Use a three-letter ISO 4217 currency code, like USD."),
  fiscal_year_start_month: z.number().int().min(1).max(12),
  sales_threshold: z.number().nonnegative().max(999_999_999_999.99),
  // Step 15 (db/neon/0019): when one calendar month's sales reach this, the
  // server emits sales.threshold_reached. 0 = off. Separate from
  // sales_threshold, which is about a single order.
  monthly_sales_threshold: z.number().nonnegative().max(999_999_999_999.99),
});
export type Settings = z.infer<typeof SettingsSchema>;

// A partial update. The tool checks that at least one field is present.
export const SettingsPatchSchema = z.object({
  currency: SettingsSchema.shape.currency.optional(),
  fiscal_year_start_month: SettingsSchema.shape.fiscal_year_start_month.optional(),
  sales_threshold: SettingsSchema.shape.sales_threshold.optional(),
  monthly_sales_threshold: SettingsSchema.shape.monthly_sales_threshold.optional(),
});
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

// An hour is short enough that a missed cache clear can't last long, and long
// enough that a dashboard doesn't query Neon on every widget refresh.
const CACHE_TTL_SECONDS = 60 * 60;

const CACHE_ERROR = (operation: string, err: unknown) =>
  console.error(JSON.stringify({ event: "settings_cache_error", operation, message: redactedMessage(err) }));

// Reads settings for the context's company: KV first, then Neon.
export async function getSettings(tenant: TenantContext): Promise<Settings> {
  const key = tenantKey(tenant, "settings");

  // A cache is never required. If KV is unavailable, the database still
  // answers; an invalid cached value (a stale format after a deploy) is
  // ignored and replaced.
  try {
    const cached = await env.SETTINGS.get(key, "json");
    const parsed = SettingsSchema.safeParse(cached);
    if (parsed.success) return parsed.data;
  } catch (err) {
    CACHE_ERROR("read", err);
  }

  const settings = await forTenant(tenant, async (client) => {
    const result = await client.query<Settings>(
      `SELECT currency,
              fiscal_year_start_month,
              sales_threshold::float8 AS sales_threshold,
              monthly_sales_threshold::float8 AS monthly_sales_threshold
         FROM company_settings
        WHERE org_id = $1`,
      [tenant.orgId],
    );
    return result.rows[0] ?? { ...DEFAULT_SETTINGS };
  });

  try {
    await env.SETTINGS.put(key, JSON.stringify(settings), { expirationTtl: CACHE_TTL_SECONDS });
  } catch (err) {
    CACHE_ERROR("write", err);
  }
  return settings;
}

// Saves only the fields the admin sent, keeping the rest as they are. One
// upsert handles both the first update (no row yet) and later ones, and the
// RETURNING clause gives the tool the merged result to show.
export async function updateSettings(tenant: TenantContext, patch: SettingsPatch): Promise<Settings> {
  const settings = await forTenant(tenant, async (client) => {
    const result = await client.query<Settings>(
      `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, monthly_sales_threshold, updated_at)
       VALUES ($1, COALESCE($2::text, 'USD'), COALESCE($3::int, 1), COALESCE($4::numeric, 0), COALESCE($5::numeric, 0), now())
       ON CONFLICT (org_id) DO UPDATE
         SET currency                = COALESCE($2::text, company_settings.currency),
             fiscal_year_start_month = COALESCE($3::int, company_settings.fiscal_year_start_month),
             sales_threshold         = COALESCE($4::numeric, company_settings.sales_threshold),
             monthly_sales_threshold = COALESCE($5::numeric, company_settings.monthly_sales_threshold),
             updated_at              = now()
       RETURNING currency,
                 fiscal_year_start_month,
                 sales_threshold::float8 AS sales_threshold,
                 monthly_sales_threshold::float8 AS monthly_sales_threshold`,
      [
        tenant.orgId,
        patch.currency ?? null,
        patch.fiscal_year_start_month ?? null,
        patch.sales_threshold ?? null,
        patch.monthly_sales_threshold ?? null,
      ],
    );
    return result.rows[0]!;
  });

  // The database is now the truth. Clear the old cached copy so the next read
  // (by this company only) fetches the new values. If KV is down, the old copy
  // expires within an hour rather than living forever.
  try {
    await env.SETTINGS.delete(tenantKey(tenant, "settings"));
  } catch (err) {
    CACHE_ERROR("delete", err);
  }
  return settings;
}

// The month names for the tool's text, so a model (and a person) doesn't have
// to translate "4" into April.
export const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;
