import { writeScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { parseOrderImport, packOrders } from "../imports/csv";
import { BATCH_ROWS, CSV_COLUMNS, MAX_CSV_BYTES, MAX_IMPORT_ROWS, SEND_CHUNK, type ImportBatch } from "../imports/message";
import { chargeUsage, refundUsage, shareOf } from "../billing/enforce";
import { confirm, confirmationInputs } from "../confirm";
import { getTenant } from "../tenant";
import { tenantEnvelope } from "../tenant/envelope";
import { safeDbErrorFields, salesDbUnavailable, toolError } from "./errors";
import { requireAdmin } from "./require-admin";
import { writeLimit } from "./write-limit";
import { withSpan } from "../observability";

// Starts a bulk import of orders from CSV text and answers at once with an
// import ID. The orders are written later, in the background, by the Worker's
// queue consumer (prompt 5); get_import_status (prompt 6) reports progress.
//
// This tool does three things only: check the file's shape, save one `imports`
// row (so there is something to look up), and put the rows on the queue. It
// writes no orders itself, so it can't time out on a big file.

const inputSchema = z.strictObject({
  csv: z
    .string()
    .min(1)
    .max(MAX_CSV_BYTES)
    .describe(
      `The CSV text, whole. The first line must be exactly: ${CSV_COLUMNS.join(",")}. One line per order line; lines sharing an order_ref form one order (at most 50 lines each). ` +
        `Dates are YYYY-MM-DD; customer_id and product_id are the ids from the company's own data. At most ${MAX_IMPORT_ROWS} rows and ${MAX_CSV_BYTES / 1000} KB.`,
    ),
  // Step 16: the two-call confirmation for clients without elicitation (src/confirm.ts).
  ...confirmationInputs,
});

const outputSchema = z.object({
  import_id: z.string().describe("Pass this to get_import_status to follow the import."),
  status: z.literal("queued"),
  rows: z.number().int().describe("Data rows accepted for import."),
  orders: z.number().int().describe("Orders those rows make up."),
  batches: z.number().int().describe("Messages put on the queue."),
});

export function registerBulkImportOrders(server: McpServer): void {
  server.registerTool(
    "bulk_import_orders",
    {
      scopeChallenge: writeScope(),
      title: "Import many orders from a CSV (admins only)",
      description:
        "Starts a background import of many sales orders from CSV text, for a company's order history or a large batch. It answers straight away with an import_id; the orders are saved afterwards, a few seconds to minutes later, so they won't show in list_orders at once. " +
        `Use it only when the user supplies CSV data to load (and has confirmed they want it imported); for one order use create_order. Each call starts a NEW import, so don't call it twice with the same file: a repeat imports the orders twice. ` +
        `The CSV's first line must be exactly ${CSV_COLUMNS.join(",")}; lines that share an order_ref are the lines of one order. Limits: ${MAX_IMPORT_ROWS} rows, ${MAX_CSV_BYTES / 1000} KB, 50 lines per order. ` +
        "If the file is wrong the call is refused and nothing is imported; the error says which row to fix. Prices come from the catalog, never from the CSV, and the company is always the user's own. " +
        "Only company admins may use it; for anyone else it returns a 403 error, which you should pass on plainly rather than retry. " +
        "No tool can delete imported orders, so the admin must confirm by typing the number of orders: the first call changes nothing and asks them (a form, or a confirmation_token to send back with confirm_text). Each confirmation works once. " +
        "After it returns, tell the user the import_id and that it is running, then check progress with get_import_status.",
      inputSchema,
      outputSchema,
      annotations: {
        // It writes (an imports row, queue messages, and later orders).
        readOnlyHint: false,
        // It only adds; it never changes or deletes existing orders.
        destructiveHint: false,
        // Calling it again starts a second import of the same rows, so it is NOT safe to retry blindly.
        idempotentHint: false,
        // The queue and the database are this server's own.
        openWorldHint: false,
      },
    },
    async ({ csv, confirmation_token, confirm_text }, ctx) => {
      const limited = await writeLimit("bulk_import_orders");
      if (limited) return limited;
      const tenant = getTenant();
      const refused = requireAdmin(tenant, "import orders in bulk");
      if (refused) return refused;

      const parsed = parseOrderImport(csv);
      if (!parsed.ok) return toolError(`Nothing was imported. ${parsed.error}`);

      // Step 20: how much of the month's imported rows this uses. It is refused
      // here if the plan's rows are used up, and the question below says how much it uses.
      const share = await shareOf("bulk_import_orders", "importRows", parsed.rows);
      if (share.refusal) return share.refusal;

      // Step 16: imported orders can't be deleted by any tool, and a repeat
      // imports them twice, so the admin confirms by typing the order count.
      // A confirmation works once (src/confirm.ts), so it can't start a second import.
      const confirmed = await confirm(
        ctx,
        {
          tool: "bulk_import_orders",
          args: { csv },
          word: String(parsed.orders.length),
          action: `This imports ${parsed.orders.length} order(s) (${parsed.rows} CSV rows) into your company's sales data, in the background. No tool can delete them afterwards.${share.sentence ? ` ${share.sentence}` : ""}`,
        },
        { confirmation_token, confirm_text },
      );
      if (!confirmed.ok) return confirmed.result;
      // Counted now, after the confirmation, so a question nobody answered costs nothing.
      const charged = await chargeUsage("bulk_import_orders", "importRows", parsed.rows);
      if (charged) return charged;

      const importId = crypto.randomUUID();
      const groups = packOrders(parsed.orders);

      // The row first: a message with no import behind it would have nothing to report to.
      try {
        await forTenant(tenant, (client) =>
          client.query(
            `INSERT INTO imports (org_id, import_id, started_by, request_id, total_rows, total_orders, total_batches)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [tenant.orgId, importId, tenant.userId, tenant.requestId, parsed.rows, parsed.orders.length, groups.length],
          ),
        );
      } catch (err) {
        await refundUsage("importRows", parsed.rows);
        return salesDbUnavailable("bulk_import_orders", err);
      }

      // One message per group of whole orders. The envelope says who the work
      // is for; it comes from the verified token, never from the CSV.
      const envelope = tenantEnvelope(tenant);
      const messages = groups.map((orders, i) => ({
        body: { v: 1, envelope, importId, batchNo: i + 1, orders } satisfies ImportBatch,
        contentType: "json" as const,
      }));

      try {
        for (let i = 0; i < messages.length; i += SEND_CHUNK) {
          await withSpan("queue.send", { "queue.name": "order-imports", "queue.messages": messages.slice(i, i + SEND_CHUNK).length }, () => env.ORDER_IMPORTS.sendBatch(messages.slice(i, i + SEND_CHUNK)));
        }
      } catch (err) {
        console.error(JSON.stringify({ event: "import_send_failed", importId, ...safeDbErrorFields(err) }));
        // Say so on the import, so a status check doesn't wait for batches that never arrive.
        // (If some chunks did go out, the consumer skips an import that isn't 'queued'.)
        await forTenant(tenant, (client) =>
          client.query("UPDATE imports SET status = 'failed', refused_reason = $3, finished_at = now() WHERE org_id = $1 AND import_id = $2", [
            tenant.orgId,
            importId,
            "The rows could not be put on the queue.",
          ]),
        ).catch(() => {});
        await refundUsage("importRows", parsed.rows);
        return toolError("Nothing was imported: the rows could not be put on the queue. Try bulk_import_orders again in a moment with the same CSV.");
      }

      const result = { import_id: importId, status: "queued" as const, rows: parsed.rows, orders: parsed.orders.length, batches: groups.length };
      return {
        content: [
          {
            type: "text",
            text: `Import ${importId} is queued: ${result.rows} rows making ${result.orders} orders, in ${result.batches} batches of up to ${BATCH_ROWS} rows. The orders are saved in the background; follow progress with get_import_status.`,
          },
        ],
        structuredContent: result,
      };
    },
  );
}
