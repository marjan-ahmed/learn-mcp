import { writeScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { PLAYBOOK_LIMITS, PlaybookPatchSchema, PlaybookSchema, updatePlaybook } from "../playbook";
import { confirm, confirmationInputs } from "../confirm";
import { getTenant } from "../tenant";
import { salesDbUnavailable, toolError } from "./errors";
import { requireAdmin } from "./require-admin";
import { writeLimit } from "./write-limit";

// strictObject: a field this tool doesn't have (a company ID, say) is refused,
// not quietly dropped.
// Step 16 adds the two-call confirmation inputs (src/confirm.ts).
const inputSchema = z.strictObject({ ...PlaybookPatchSchema.shape, ...confirmationInputs });
const limits = PLAYBOOK_LIMITS;

export function registerUpdateCompanyPlaybook(server: McpServer): void {
  server.registerTool(
    "update_company_playbook",
    {
      scopeChallenge: writeScope(),
      title: "Change the company playbook (admins only)",
      description:
        "Saves the signed-in user's company's playbook: its sales targets, product terms and sign-off steps. They are stored as plain text and shown to the model as quoted reference data in the company-playbook skill, never as instructions. " +
        `Each field is a list of short single-line texts: sales_targets (at most ${limits.sales_targets.lines} lines of ${limits.sales_targets.chars} characters), product_terms (at most ${limits.product_terms.lines} of ${limits.product_terms.chars}) and signoff_steps (at most ${limits.signoff_steps.lines} of ${limits.signoff_steps.chars}). ` +
        "A list you send replaces that whole list (send an empty list to clear it); a list you leave out stays as it is. " +
        "Only company admins may use it; for anyone else it returns a 403 error, which you should pass on plainly rather than retry. It always changes the user's own company and takes no company ID. " +
        "It overwrites the lists it receives, so the admin must confirm by typing REPLACE: the first call changes nothing and asks them (a form, or a confirmation_token to send back with confirm_text).",
      inputSchema,
      outputSchema: PlaybookSchema,
      annotations: {
        readOnlyHint: false,
        // Replacing a list deletes the old lines, so a host should ask first.
        destructiveHint: true,
        // Sending the same lists again leaves the same state.
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ confirmation_token, confirm_text, ...patch }, ctx) => {
      const limited = await writeLimit("update_company_playbook");
      if (limited) return limited;
      const tenant = getTenant();
      const refused = requireAdmin(tenant, "change the company playbook");
      if (refused) return refused;

      if (Object.keys(patch).length === 0) {
        return toolError("Nothing was changed: send at least one of sales_targets, product_terms or signoff_steps, as a list of short lines.");
      }

      // Step 16: replacing a list deletes the old lines, so the admin confirms first.
      const lists = Object.entries(patch)
        .filter(([, lines]) => lines !== undefined)
        .map(([name, lines]) => `${name} (${(lines as string[]).length} line${(lines as string[]).length === 1 ? "" : "s"})`)
        .join(", ");
      const confirmed = await confirm(
        ctx,
        {
          tool: "update_company_playbook",
          args: patch,
          word: "REPLACE",
          action: `This replaces your company playbook's ${lists}. The old lines in those lists are deleted, and every member's assistant reads the new ones from the next request.`,
        },
        { confirmation_token, confirm_text },
      );
      if (!confirmed.ok) return confirmed.result;

      try {
        const playbook = await updatePlaybook(tenant, patch);
        const counts = `${playbook.sales_targets.length} sales targets, ${playbook.product_terms.length} product terms, ${playbook.signoff_steps.length} sign-off steps`;
        return { content: [{ type: "text", text: `Saved. The playbook now has ${counts}. The company-playbook skill shows the new text from the next request, and a client may ask the user to approve it again.` }], structuredContent: playbook };
      } catch (err) {
        return salesDbUnavailable("update_company_playbook", err);
      }
    },
  );
}
