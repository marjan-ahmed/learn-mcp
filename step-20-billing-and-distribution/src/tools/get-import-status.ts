import { readScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { quote, untrustedResult } from "../untrusted";
import { forTenant } from "../db/tenant";
import { getTenant } from "../tenant";
import { salesDbUnavailable, toolError } from "./errors";

// Reports how a bulk import is going: rows done, rows failed and why, and
// whether it is finished. It only reads, and only the signed-in user's own
// imports: the query names the company AND the user who started the import, so
// another user's import (even a colleague's in the same company) looks exactly
// like one that doesn't exist.
//
// The answer stays small however big the import is. The counts are COUNTED from
// import_rows (never stored as numbers that could drift), and the failures are
// capped: up to 10 listed one by one, and above that the 5 commonest reasons
// with how many rows each, plus a few example row numbers.

const MAX_LISTED = 10;
const MAX_GROUPS = 5;

const inputSchema = z.strictObject({
  import_id: z.uuid().describe("The import_id that bulk_import_orders returned."),
});

const outputSchema = z.object({
  import_id: z.string(),
  status: z.enum(["queued", "running", "finished", "refused", "failed"]),
  finished: z.boolean().describe("True once nothing more will happen: finished, refused or failed. False while rows are still being processed."),
  total_rows: z.number().int(),
  rows_done: z.number().int().describe("Rows that became part of an order."),
  rows_failed: z.number().int(),
  rows_waiting: z.number().int().describe("Rows with no result yet."),
  refused_reason: z.string().nullable().describe("Why an import was stopped or failed; null otherwise."),
  failures: z
    .array(z.object({ row: z.number().int(), reason: z.string() }))
    .describe(`Each failed row with its reason, when there are at most ${MAX_LISTED}; empty when there are more (see failure_reasons).`),
  failure_reasons: z
    .array(z.object({ reason: z.string(), rows: z.number().int(), example_rows: z.array(z.number().int()) }))
    .describe(`When there are more than ${MAX_LISTED} failed rows: the ${MAX_GROUPS} commonest reasons, how many rows each, and up to 5 example row numbers.`),
});

type ImportRow = { status: z.infer<typeof outputSchema>["status"]; total_rows: number; refused_reason: string | null };

export function registerGetImportStatus(server: McpServer): void {
  server.registerTool(
    "get_import_status",
    {
      scopeChallenge: readScope(),
      title: "Check a bulk order import",
      description:
        "Shows how an import started with bulk_import_orders is going: how many rows became orders, how many failed and why, and whether it has finished. " +
        "Use it after bulk_import_orders, with the import_id it returned, whenever the user asks how the import is going. " +
        "Imports run in the background, usually within a minute: if finished is false, tell the user it is still running and check again a little later (wait at least 10 seconds between checks, and don't check in a tight loop). " +
        "When rows failed, tell the user which rows and why (each reason says what to fix), and that they can fix those rows and import only those rows again as a new import (leave out the rows that worked, or they would be imported twice). " +
        `If there are more than ${MAX_LISTED} failures you get the commonest reasons with example row numbers instead of every row. ` +
        "Only imports the signed-in user started are shown; any other import_id answers 'not found'. It changes nothing.",
      inputSchema,
      outputSchema,
      annotations: {
        // It only reads.
        readOnlyHint: true,
        destructiveHint: false,
        // Asking twice gives the same answer (or a later, fuller one).
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ import_id }) => {
      const tenant = getTenant();
      try {
        const found = await forTenant(tenant, async (client) => {
          const imp = await client.query<ImportRow>(
            // The company (RLS and org_id) and the user: only the caller's own imports.
            "SELECT status, total_rows, refused_reason FROM imports WHERE org_id = $1 AND import_id = $2 AND started_by = $3",
            [tenant.orgId, import_id, tenant.userId],
          );
          const row = imp.rows[0];
          if (!row) return null;

          const counts = await client.query<{ done: number; failed: number }>(
            `SELECT count(*) FILTER (WHERE ok)::int AS done, count(*) FILTER (WHERE NOT ok)::int AS failed
             FROM import_rows WHERE org_id = $1 AND import_id = $2`,
            [tenant.orgId, import_id],
          );
          const { done, failed } = counts.rows[0]!;

          let failures: { row: number; reason: string }[] = [];
          let reasons: { reason: string; rows: number; example_rows: number[] }[] = [];
          if (failed > 0 && failed <= MAX_LISTED) {
            const list = await client.query<{ row_no: number; reason: string }>(
              "SELECT row_no, reason FROM import_rows WHERE org_id = $1 AND import_id = $2 AND NOT ok ORDER BY row_no LIMIT $3",
              [tenant.orgId, import_id, MAX_LISTED],
            );
            failures = list.rows.map((r) => ({ row: r.row_no, reason: r.reason }));
          } else if (failed > MAX_LISTED) {
            const groups = await client.query<{ reason: string; n: number; example_rows: number[] }>(
              `SELECT reason, count(*)::int AS n, (array_agg(row_no ORDER BY row_no))[1:5] AS example_rows
               FROM import_rows WHERE org_id = $1 AND import_id = $2 AND NOT ok
               GROUP BY reason ORDER BY n DESC, reason LIMIT $3`,
              [tenant.orgId, import_id, MAX_GROUPS],
            );
            reasons = groups.rows.map((g) => ({ reason: g.reason, rows: g.n, example_rows: g.example_rows }));
          }
          return { row, done, failed, failures, reasons };
        });

        if (!found) {
          return toolError(
            "No import with that ID was found among your imports. Check the import_id that bulk_import_orders returned. Imports started by someone else aren't shown.",
          );
        }

        const { row, done, failed, failures, reasons } = found;
        const finished = row.status === "finished" || row.status === "refused" || row.status === "failed";
        const result = {
          import_id,
          status: row.status,
          finished,
          total_rows: row.total_rows,
          rows_done: done,
          rows_failed: failed,
          rows_waiting: Math.max(row.total_rows - done - failed, 0),
          refused_reason: row.refused_reason,
          failures,
          failure_reasons: reasons,
        };
        const head = finished
          ? row.status === "finished"
            ? "Finished"
            : `Stopped (${row.status})`
          : row.status === "queued"
            ? "Queued, not started yet"
            : "Still running";
        // Step 16: failure reasons quote the CSV's own order_ref, which whoever
        // wrote the file chose, so they are marked as data (src/untrusted.ts).
        return untrustedResult(
          `${head}: ${done} of ${row.total_rows} rows imported, ${failed} failed, ${result.rows_waiting} waiting.${row.refused_reason ? ` ${row.refused_reason}` : ""}`,
          result,
          ["failures[].reason", "failure_reasons[].reason"],
        );
      } catch (err) {
        return salesDbUnavailable("get_import_status", err);
      }
    },
  );
}
