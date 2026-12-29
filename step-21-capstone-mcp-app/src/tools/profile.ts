import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { CLASSES, ProfileInputSchema, ProfileSchema, readProfile, saveProfile, SUBJECTS, type Profile } from "../profile";
import { readScope, writeScope } from "../scope";
import { getTenant } from "../tenant";
import { databaseUnavailable, toolError } from "./errors";
import { READ_HINTS } from "./inputs";

const outputSchema = z.object({
  profile: z.object({ grade: z.number(), subjects: z.array(z.string()), exam_date: z.string().optional(), skip_topic_test: z.boolean().optional() }).nullable().describe("null when the person hasn't chosen yet."),
});

const choices = `Parts: ${CLASSES.map((c) => `${c.grade} (${c.name})`).join(", ")}. Subjects: ${SUBJECTS.map((s) => s.slug).join(", ")}.`;

function result(profile: Profile | null) {
  const text = profile
    ? `${CLASSES.find((c) => c.grade === profile.grade)?.name}, studying: ${profile.subjects.join(", ")}.${profile.exam_date ? ` Exam on ${profile.exam_date}.` : ""}${profile.skip_topic_test ? " They skipped the short test after a topic in the last week, so don't offer one." : ""}`
    : `Not chosen yet. Ask the person whether they are in SSC or HSSC, Part I or II, and for every subject they want to study, then call set_my_profile. ${choices}`;
  return { content: [{ type: "text" as const, text }], structuredContent: { profile } };
}

export function registerProfileTools(server: McpServer): void {
  server.registerTool(
    "get_my_profile",
    {
      title: "My part and subjects",
      description: "The signed-in person's level (SSC or HSSC), part and chosen subjects. Null until they have chosen.",
      inputSchema: z.strictObject({}),
      outputSchema,
      annotations: READ_HINTS,
      scopeChallenge: readScope(),
    },
    async () => {
      const tenant = getTenant();
      try {
        return result(await forTenant(tenant, (c) => readProfile(c, tenant)));
      } catch (err) {
        return databaseUnavailable("get_my_profile", err);
      }
    },
  );
  server.registerTool(
    "set_my_profile",
    {
      title: "Change my class and subjects",
      description: "Changes the saved part, subjects, exam date, whether the short test after a topic was skipped, or any of them. Whatever is left out stays as it was. A subjects list replaces the old one.",
      inputSchema: ProfileInputSchema.partial(),
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      scopeChallenge: writeScope(),
    },
    async (change) => {
      const tenant = getTenant();
      try {
        const saved = await forTenant(tenant, async (c) => {
          const next = ProfileSchema.safeParse({ ...(await readProfile(c, tenant)), ...change });
          return next.success ? saveProfile(c, tenant, next.data, change.skip_topic_test) : null;
        });
        return saved ? result(saved) : toolError(`Nothing was saved: the first time, send both grade and subjects. ${choices}`);
      } catch (err) {
        return databaseUnavailable("set_my_profile", err);
      }
    },
  );
}
