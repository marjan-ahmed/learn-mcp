import { readScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getSettings, MONTHS, SettingsSchema } from "../settings";
import { getTenant } from "../tenant";
import { salesDbUnavailable } from "./errors";

export function settingsText(settings: z.infer<typeof SettingsSchema>): string {
  const threshold =
    settings.sales_threshold === 0
      ? "no sales threshold"
      : `sales at or above ${settings.sales_threshold.toFixed(2)} need attention`;
  const monthly =
    settings.monthly_sales_threshold === 0
      ? "no monthly sales threshold"
      : `a month whose sales reach ${settings.monthly_sales_threshold.toFixed(2)} sends a sales.threshold_reached event`;
  return `Your company's settings: currency ${settings.currency}; fiscal year starts in ${MONTHS[settings.fiscal_year_start_month - 1]}; ${threshold}; ${monthly}.`;
}

export function registerGetCompanySettings(server: McpServer): void {
  server.registerTool(
    "get_company_settings",
    {
      scopeChallenge: readScope(),
      title: "Get the company's settings",
      description:
        "Reads the signed-in user's company settings: the currency for its sales, the month its fiscal year starts, and the order total at which a sale needs attention (0 means the company has set none). The currency applies to every amount the sales tools return. Every member may read them; only an admin may change them with update_company_settings. It always reads the user's own company and takes no company ID.",
      inputSchema: z.strictObject({}),
      outputSchema: SettingsSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const tenant = getTenant();
      try {
        const settings = await getSettings(tenant);
        return {
          content: [{ type: "text", text: settingsText(settings) }],
          structuredContent: settings,
        };
      } catch (err) {
        return salesDbUnavailable("get_company_settings", err);
      }
    },
  );
}
