import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const inputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "An IANA time zone name such as \"Asia/Karachi\", \"Europe/London\" or \"America/New_York\". Leave it out to get the time in UTC.",
    ),
});

const outputSchema = z.object({
  timezone: z.string().describe("The IANA time zone the local time is shown in."),
  localTime: z.string().describe("The current date and time in that zone, written for people."),
  utc: z.string().describe("The same moment as an ISO 8601 timestamp in UTC."),
});

// Intl throws a RangeError for a name it doesn't know, which makes a cheap
// validity check without shipping a list of time zones.
function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function registerGetTime(server: McpServer): void {
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Returns the current date and time, either in a given IANA time zone or in UTC. Use it when the user asks what time or date it is, now or in a city or region; convert a city to its IANA zone first (Lahore is \"Asia/Karachi\").",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        // Not idempotent: the answer changes every second.
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      if (!isValidTimeZone(zone)) {
        // A recoverable error: the model can read it, fix the name and retry.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${zone}" is not a valid IANA time zone. Use a name like "Asia/Karachi" or "Europe/London", or leave timezone out for UTC.`,
            },
          ],
        };
      }

      const now = new Date();
      const localTime = new Intl.DateTimeFormat("en-GB", {
        timeZone: zone,
        dateStyle: "full",
        timeStyle: "long",
      }).format(now);
      const result = { timezone: zone, localTime, utc: now.toISOString() };

      return {
        content: [{ type: "text", text: `It is ${localTime} (${zone}).` }],
        structuredContent: result,
      };
    },
  );
}
