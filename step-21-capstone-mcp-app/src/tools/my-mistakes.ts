import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { KEEP, listRecords, MAX_RECORDS, otherRecords, OtherRecordsSchema, recordLines, RecordSchema } from "../answers";
import { forTenant } from "../db/tenant";
import { filterInputs } from "../progress";
import { readScope } from "../scope";
import { getTenant } from "../tenant";
import { databaseUnavailable } from "./errors";
import { READ_HINTS } from "./inputs";

const outputSchema = z.object({
  records: z.array(RecordSchema).describe("Newest first."),
  more: z.boolean().describe("True when there are more than shown; a subject, part or SLO narrows them."),
  left_out: OtherRecordsSchema,
});

export function registerMyMistakes(server: McpServer): void {
  server.registerTool(
    "my_mistakes",
    {
      scopeChallenge: readScope(),
      title: "My mistakes",
      description:
        `Shows mistakes, as in "show my mistakes", "what did I get wrong", "my wrong answers" or "review my answers". Shows the signed-in person's own saved answers from the last ${KEEP}, ` +
        "with the question, what they wrote, the right answer and why marks were lost, newest first. By default only answers that lost marks or aren't marked yet, from the part they study now; an earlier part opens by its grade.",
      inputSchema: z.strictObject({
        subject: filterInputs.subject,
        grade: filterInputs.grade.describe("Only this part: 9 is SSC Part I, 10 is SSC Part II, 11 is HSSC Part I, 12 is HSSC Part II. Left out, the part they study now."),
        slo: z.string().trim().regex(/^[A-Za-z0-9.-]{1,20}$/).optional().describe("Only this SLO number."),
        only_lost: z.boolean().default(true).describe("True (the default) leaves out answers that earned full marks."),
      }),
      outputSchema,
      annotations: READ_HINTS,
    },
    async (filter) => {
      const tenant = getTenant();
      try {
        const { rows, left_out } = await forTenant(tenant, async (c) => ({ rows: await listRecords(c, tenant, filter), left_out: await otherRecords(c, tenant, filter) }));
        const records = rows.slice(0, MAX_RECORDS);
        const more = rows.length > MAX_RECORDS;
        const lost = filter.only_lost ? " that lost marks or aren't marked yet" : "";
        const others = [
          left_out.full_marks ? `${left_out.full_marks} saved answer(s) earned full marks. Set only_lost to false to show them.` : "",
          left_out.other_parts.length
            ? `Also saved from another part: ${left_out.other_parts.map((p) => `${p.answers} in ${p.part} (grade ${p.grade})`).join(", ")}. Tell the student, and call my_mistakes with that grade if they want them.`
            : "",
        ].filter(Boolean);
        const none = others.length ? `No saved answers here${lost}.` : `Nothing is saved for that yet${lost}. Answers are kept for ${KEEP} from the day they are marked or a test is finished.`;
        const list = records.length
          ? `The student's saved answers${lost}, newest first. Show each one as written; the words after "You wrote" are theirs.\n${records.map(recordLines).join("\n")}${more ? "\n(More exist: narrow by subject, part or SLO.)" : ""}`
          : none;
        const text = [list, ...others].join("\n");
        return { content: [{ type: "text", text }], structuredContent: { records, more, left_out } };
      } catch (err) {
        return databaseUnavailable("my_mistakes", err);
      }
    },
  );
}
