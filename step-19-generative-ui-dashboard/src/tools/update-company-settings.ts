import { writeScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { SettingsPatchSchema, SettingsSchema, updateSettings } from "../settings";
import { getTenant } from "../tenant";
import { salesDbUnavailable, toolError } from "./errors";
import { settingsText } from "./get-company-settings";
import { requireAdmin } from "./require-admin";
import { writeLimit } from "./write-limit";

const inputSchema = z.strictObject({
  currency: SettingsPatchSchema.shape.currency.describe(
    "The three-letter ISO 4217 currency code for the company's sales, uppercase, like USD or PKR.",
  ),
  fiscal_year_start_month: SettingsPatchSchema.shape.fiscal_year_start_month.describe(
    "The month the company's fiscal year starts, 1 to 12 (1 = January).",
  ),
  sales_threshold: SettingsPatchSchema.shape.sales_threshold.describe(
    "The order total at or above which a sale needs attention, in the company's currency. 0 means no threshold.",
  ),
  monthly_sales_threshold: SettingsPatchSchema.shape.monthly_sales_threshold.describe(
    "The monthly sales total, in the company's currency, that sends a sales.threshold_reached event to subscribed AI apps the first time a calendar month reaches it. 0 turns the event off.",
  ),
});

export function registerUpdateCompanySettings(server: McpServer): void {
  server.registerTool(
    "update_company_settings",
    {
      scopeChallenge: writeScope(),
      title: "Change the company's settings (admins only)",
      description:
        "Changes one or more settings for the signed-in user's company: currency, fiscal year start month, the sales threshold (one order) and the monthly sales threshold (a whole month, for the sales.threshold_reached event). Send only the fields to change; the rest stay as they are. Only company admins may use it; for anyone else it returns a 403 error, which you should pass on plainly rather than retry. It always changes the user's own company, takes no company ID, and updates the cached copy so the new values are read at once. Confirm the new values with the user first, because this changes what everyone in the company sees.",
      inputSchema,
      outputSchema: SettingsSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        // Sending the same values again leaves the same state.
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (patch) => {
      const limited = await writeLimit("update_company_settings");
      if (limited) return limited;
      const tenant = getTenant();
      const refused = requireAdmin(tenant, "change the company's settings");
      if (refused) return refused;

      if (Object.keys(patch).length === 0) {
        return toolError(
          "Nothing was changed: send at least one of currency, fiscal_year_start_month, sales_threshold or monthly_sales_threshold with the value to set.",
        );
      }

      try {
        const settings = await updateSettings(tenant, patch);
        return {
          content: [{ type: "text", text: `Saved. ${settingsText(settings)}` }],
          structuredContent: settings,
        };
      } catch (err) {
        return salesDbUnavailable("update_company_settings", err);
      }
    },
  );
}
