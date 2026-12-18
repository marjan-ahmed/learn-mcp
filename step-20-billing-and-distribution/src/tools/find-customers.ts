import { readScope } from "../scope";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { FIND_CUSTOMERS_SQL, MAX_CUSTOMERS } from "../sales/customers";
import { nameWords } from "../search";
import { getTenant } from "../tenant";
import { quote, untrustedResult } from "../untrusted";
import { singleLineText } from "../validation";
import { salesDbUnavailable, toolError } from "./errors";

// Step 19: look a customer up by name or city, and show nothing on screen.
// Found in the ChatGPT eval: before create_order the model had no lookup tool,
// so it called list_orders and get_sales_summary to find "Amna Traders", and
// each opened a widget the user never asked for. Same rules as every read: no
// company in the input, the rows come from inside forTenant, and names are
// stored text handed back as data (src/untrusted.ts).

// `search`, not `query`: test/annotations.test.ts refuses SQL-like field names.
const inputSchema = z.strictObject({
  search: singleLineText(100).describe("The customer's name, or part of it, and optionally the city: 'Amna Traders', 'amna', 'pharmacy multan'. Not an id."),
  limit: z.number().int().min(1).max(MAX_CUSTOMERS).default(5).describe(`How many customers to return, 1 to ${MAX_CUSTOMERS}.`),
});

const customerSchema = z.object({
  customer_id: z.number().int().positive().describe("The id that create_order, add_to_draft and list_orders take."),
  name: z.string(),
  city: z.string(),
  orders: z.number().int().describe("How many orders this customer has placed."),
  last_order: z.string().nullable().describe("The date of their latest order, or null if they have none."),
});

const outputSchema = z.object({
  search: z.string(),
  customers: z.array(customerSchema).describe("Your company's customers whose name or city contains every word of the search, by name. Empty when none does."),
});

export function registerFindCustomers(server: McpServer): void {
  server.registerTool(
    "find_customers",
    {
      scopeChallenge: readScope(),
      title: "Find a customer",
      description:
        "Finds the signed-in user's own company's customers by name or city and returns each one's id, name, city, number of orders and latest order date. It shows nothing on screen. " +
        "Use it whenever you need a customer's id from a name: before create_order, add_to_draft, or a customer filter on list_orders ('orders from Amna Traders'). " +
        "Never use list_orders or get_sales_summary to look up a customer: they open a table or chart on the user's screen. " +
        "If several customers match, ask the user which one; if none does, say so and never invent an id. " +
        "Read-only; it takes no company ID.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ search, limit }) => {
      const words = nameWords(search);
      if (words.length === 0) return toolError("Give part of the customer's name, like 'Amna Traders', and call find_customers again.");

      const tenant = getTenant();
      let customers: z.infer<typeof customerSchema>[];
      try {
        const { rows } = await forTenant(tenant, (client) => client.query<z.infer<typeof customerSchema>>(FIND_CUSTOMERS_SQL, [tenant.orgId, words, limit]));
        customers = rows;
      } catch (err) {
        return salesDbUnavailable("find_customers", err);
      }

      if (customers.length === 0) {
        return {
          content: [{ type: "text", text: `None of your customers has a name or city with all of "${search}". Ask the user for the exact name; never invent a customer id.` }],
          structuredContent: { search, customers },
        };
      }
      const lines = customers.map((c) => `- ${quote(c.name)}, ${quote(c.city)} (customer_id ${c.customer_id}, ${c.orders} orders, last ${c.last_order ?? "never"})`);
      const text =
        `Your customers matching "${search}":\n${lines.join("\n")}\n` +
        (customers.length > 1 ? "Several match: ask the user which one before using an id." : "Use this customer_id; there is no need to look it up again.");
      return untrustedResult(text, { search, customers }, ["customers[].name", "customers[].city"]);
    },
  );
}
