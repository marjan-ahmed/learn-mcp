import { McpServer } from "@modelcontextprotocol/server";
import { registerAddPolicyDocument } from "./tools/add-policy-document";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerApproveReport } from "./tools/approve-report";
import { registerBulkImportOrders } from "./tools/bulk-import-orders";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerCreateOrder } from "./tools/create-order";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerDraftOrderTools } from "./tools/draft-order";
import { registerFindProducts } from "./tools/find-products";
import { registerGetCompanySettings } from "./tools/get-company-settings";
import { registerGetImportStatus } from "./tools/get-import-status";
import { registerGetReportStatus } from "./tools/get-report-status";
import { registerGetSalesSummary } from "./tools/get-sales-summary";
import { registerInviteMember } from "./tools/invite-member";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListMyCompanies } from "./tools/list-my-companies";
import { registerListOrders } from "./tools/list-orders";
import { registerListRecentEvents } from "./tools/list-recent-events";
import { registerRemoveMember } from "./tools/remove-member";
import { registerSearchSalesPolicy } from "./tools/search-sales-policy";
import { registerGenerateSalesReport } from "./tools/generate-sales-report";
import { registerStartSalesReport } from "./tools/start-sales-report";
import { registerUpdateCompanyPlaybook } from "./tools/update-company-playbook";
import { registerUpdateCompanySettings } from "./tools/update-company-settings";
import { attachEvents } from "./events/handlers";
import { skills } from "./skills";
import { attachTasks } from "./tasks";
import { registerWidgetResources } from "./ui/widgets";

// The factory the handler calls on every request. It builds a brand-new
// McpServer each time, so nothing from one request can leak into another.
// The sales data lives in Neon Postgres (src/db/client.ts); every query is a
// fixed statement that takes the signed-in user's company as a parameter.
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-15",
    version: "0.1.0",
  });

  // Read-only sales tools, scoped to the caller's company. None accepts SQL.
  registerDescribeSchema(server);
  registerAnswerBusinessQuestion(server);
  registerCompareDesigns(server);
  // Step 6: page through orders, and totals by month, product or customer.
  // Step 9: list_orders also names the OrdersTable widget (src/ui/widgets.ts).
  registerListOrders(server);
  registerGetSalesSummary(server);
  // Step 8: search by meaning (the question and the products' descriptions are
  // embedded, then compared with pgvector). Both are read-only and scoped to
  // the caller's company, like every other read here.
  registerSearchSalesPolicy(server);
  registerFindProducts(server);
  // Admin-only: add or replace a policy document (split into passages, embedded, transactional).
  registerAddPolicyDocument(server);
  // Records an order and its lines in one transaction.
  registerCreateOrder(server);
  // Step 11: build an order over several calls, kept in the user's Durable Object.
  registerDraftOrderTools(server);
  // Step 12: start a background import of many orders from CSV text. It saves an
  // imports row and puts the rows on the queue; the queue consumer writes them.
  registerBulkImportOrders(server);
  // ...and the way to follow it: rows done, rows failed and why (read-only, the caller's own imports).
  registerGetImportStatus(server);
  // Step 13: a year of sales as a durable background job, and how it is going.
  registerStartSalesReport(server);
  registerGetReportStatus(server);
  // Step 14: the same run as an MCP task (tasks/get, tasks/update, tasks/cancel).
  // start_sales_report and get_report_status above stay as the fallback for
  // clients that don't support Tasks.
  registerGenerateSalesReport(server);
  attachTasks(server);
  // Admins only: the approval the report's last step waits for.
  registerApproveReport(server);
  // Admins only: the handler checks the caller's role on every call.
  registerListCompanyMembers(server);
  // A company's life: which companies you belong to, its settings, and its
  // people. list_my_companies cannot switch; reconnecting changes the token.
  registerListMyCompanies(server);
  registerGetCompanySettings(server);
  registerUpdateCompanySettings(server);
  // Step 10: the admin-only way to change the playbook the company-playbook skill shows.
  registerUpdateCompanyPlaybook(server);
  registerInviteMember(server);
  registerRemoveMember(server);

  // Step 15: the Events extension (events/list, poll, subscribe, unsubscribe).
  // The events themselves are recorded by saveOrder in the outbox and
  // delivered through the events queue (src/events/).
  attachEvents(server);
  // ...and the same events as a plain read-only tool, for AI apps without the
  // Events extension (Claude, today).
  registerListRecentEvents(server);

  // Step 9: the MCP Apps pages (ui:// resources) that tools point to.
  registerWidgetResources(server);

  // Step 10: Skills over MCP. The extension answers skills/list and skills/get
  // and serves each skill's files through resources/read (src/skills/index.ts).
  // It must be attached before the server connects, so it is done here.
  skills.attach(server);

  return server;
}
