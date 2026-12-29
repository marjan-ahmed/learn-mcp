import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { KEEP, listRecords, MAX_RECORDS, recordLines, RecordSchema } from "../answers";
import { forTenant } from "../db/tenant";
import { filterInputs } from "../progress";
import { readScope } from "../scope";
import { getTenant } from "../tenant";
import { databaseUnavailable } from "./errors";
import { READ_HINTS } from "./inputs";

const outputSchema = z.object({
  records: z.array(RecordSchema).describe("Newest first."),
  more: z.boolean().describe("True when there are more than shown; a subject, part or SLO narrows them."),
});

export function registerMyMistakes(server: McpServer): void {
  server.registerTool(
    "my_mistakes",
    {
      scopeChallenge: readScope(),
      title: "My mistakes",
      description:
        `Looks back at what the student wrote: for a student who wants to see their past answers or find their own mistakes. Shows the signed-in person's own saved answers from the last ${KEEP}, ` +
        "with the question, what they wrote, the right answer and why marks were lost, newest first. By default only answers that lost marks. Show them as written and never change their words.",
      inputSchema: z.strictObject({
        subject: filterInputs.subject,
        grade: filterInputs.grade,
        slo: z.string().trim().regex(/^[A-Za-z0-9.-]{1,20}$/).optional().describe("Only this SLO number."),
        only_lost: z.boolean().default(true).describe("True (the default) leaves out answers that earned full marks."),
      }),
      outputSchema,
      annotations: READ_HINTS,
    },
    async (filter) => {
      const tenant = getTenant();
      try {
        const rows = await forTenant(tenant, (c) => listRecords(c, tenant, filter));
        const records = rows.slice(0, MAX_RECORDS);
        const more = rows.length > MAX_RECORDS;
        const text = records.length
          ? `The student's saved answers${filter.only_lost ? " that lost marks" : ""}, newest first. Show each one as written; the words after "You wrote" are theirs.\n${records.map(recordLines).join("\n")}${more ? "\n(More exist: narrow by subject, part or SLO.)" : ""}`
          : `Nothing is saved yet${filter.only_lost ? " that lost marks" : ""}. Answers are kept for ${KEEP} from the day they are marked or a test is finished.`;
        return { content: [{ type: "text", text }], structuredContent: { records, more } };
      } catch (err) {
        return databaseUnavailable("my_mistakes", err);
      }
    },
  );
}
