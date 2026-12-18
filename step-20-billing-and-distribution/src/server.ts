import { McpServer, type ScopeChallengeHandler } from "@modelcontextprotocol/server";
import { readScope, writeScope } from "./scope";
import { registerAddPolicyDocument } from "./tools/add-policy-document";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerApproveReport } from "./tools/approve-report";
import { registerBulkImportOrders } from "./tools/bulk-import-orders";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerCreateOrder } from "./tools/create-order";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerDraftOrderTools } from "./tools/draft-order";
import { registerFindCustomers } from "./tools/find-customers";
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
import { registerShowSalesDashboard } from "./tools/show-sales-dashboard";
import { registerGenerateSalesReport } from "./tools/generate-sales-report";
import { registerStartSalesReport } from "./tools/start-sales-report";
import { registerUpdateCompanyPlaybook } from "./tools/update-company-playbook";
import { registerUpdateCompanySettings } from "./tools/update-company-settings";
import { registerUpgradePlan } from "./tools/upgrade-plan";
import { registerGetMyPlan } from "./tools/get-my-plan";
import { planCheck } from "./billing/enforce";
import { attachEvents } from "./events/handlers";
import { argKeysOf, auditCaller, classify, writeAudit } from "./audit";
import { errorType, withSpan } from "./observability";
import { verifyRequestState } from "./confirm";
import type { RateKind } from "./state/user-state";
import { rateLimit } from "./tools/rate-limit";
import { skills } from "./skills";
import { attachTasks } from "./tasks";
import { registerWidgetResources } from "./ui/widgets";

// Step 16: which scope each method that is not a tool needs. The SDK's own
// resolver covers tools/call, resources/read and prompts/get from the
// scopeChallenge each one was registered with; the extension methods below
// are dispatched by handlers of their own, so they would otherwise be the
// one way around the check. Everything not listed keeps the SDK's answer
// (no challenge).
//
// The rule is the same one the tools follow: reading needs mcp:read, and
// anything that changes data needs mcp:write.
const NON_TOOL_SCOPES: Record<string, ScopeChallengeHandler> = {
  // Skill files and widgets are read like any other content.
  "resources/read": readScope(),
  "skills/list": readScope(),
  "skills/get": readScope(),
  "events/list": readScope(),
  "events/poll": readScope(),
  "events/subscribe": writeScope(),
  "events/unsubscribe": writeScope(),
  "tasks/get": readScope(),
  "tasks/update": writeScope(),
  "tasks/cancel": writeScope(),
};

// Step 16 (SECURITY.md R8): the rate-limit kinds each tool takes on top of
// "read" (every read-only tool). Writes keep their own writeLimit inside the
// tool; the confirmation path and events/subscribe have theirs too.
const EXTRA_LIMITS: Record<string, RateKind> = {
  find_products: "search",
  search_sales_policy: "search",
  add_policy_document: "search",
  bulk_import_orders: "import",
  start_sales_report: "report",
  generate_sales_report: "report",
};

// Step 16 (R8 and R9): one wrapper around every tool's handler, put in place
// before any tool registers (registerAppTool calls registerTool too), so no
// tool can be added without it. For each call it:
//   1. takes the caller's rate-limit slots, and refuses with a clear,
//      recoverable error when one is used up (the tool doesn't run);
//   1b. step 20: checks the company's plan and counts the call in its usage
//      (src/billing/enforce.ts), refusing when the month's allowance is used up;
//   2. runs the tool;
//   3. writes one audit row (src/audit.ts): user, tool, time, outcome, code,
//      request ID and argument NAMES, never values.
// The SDK checks scopes and the input schema before this runs, so a call
// refused there (403 or invalid arguments) never reaches a tool and has no row.
function limitAndAudit(server: McpServer): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const register = server.registerTool.bind(server) as (...a: any[]) => unknown;
  // `any`: registerTool is a set of generic overloads; this wrapper passes
  // every argument through unchanged and only wraps the handler.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (server as any).registerTool = (name: string, config: any, handler: (...a: unknown[]) => unknown) => {
    const kinds: RateKind[] = [...(config?.annotations?.readOnlyHint === true ? (["read"] as const) : []), ...(EXTRA_LIMITS[name] ? [EXTRA_LIMITS[name]] : [])];
    // Step 17: the whole call is one span, "tool <name>", so the database,
    // queue and Workflow spans inside it show up under the tool that made them.
    const wrapped = (...a: unknown[]) => withSpan(`tool ${name}`, { "mcp.tool": name }, () => run(...a));
    const run = async (...a: unknown[]) => {
      const started = Date.now();
      const row = {
        ...auditCaller(),
        tool: name,
        argKeys: a.length > 1 ? argKeysOf(a[0]) : [],
      };
      let result: unknown;
      try {
        for (const kind of kinds) {
          const limited = await rateLimit(kind, name);
          if (limited) {
            result = limited;
            break;
          }
        }
        // Step 20: then the company's plan: counts this call against the month's
        // allowance, and refuses with the way out when it is used up.
        if (result === undefined) result = await planCheck(name);
        if (result === undefined || result === null) result = await handler(...a);
      } catch (err) {
        await writeAudit({ ...row, outcome: "error", code: "exception", errorType: errorType(err), durationMs: Date.now() - started });
        throw err;
      }
      await writeAudit({ ...row, ...classify(result), durationMs: Date.now() - started });
      return result;
    };
    return register(name, config, wrapped);
  };
}

// The factory the handler calls on every request. It builds a brand-new
// McpServer each time, so nothing from one request can leak into another.
// The sales data lives in Neon Postgres (src/db/client.ts); every query is a
// fixed statement that takes the signed-in user's company as a parameter.
export function createServer(): McpServer {
  const server = new McpServer(
    {
      name: "learn-mcp-step-20",
      version: "0.1.0",
    },
    {
      // Step 16: every echoed requestState is checked by the SDK BEFORE any
      // handler runs: HMAC, expiry and the bind tag (company, user, method).
      // A failure is answered with -32602 and the tool never runs. Tools then
      // read the verified payload with ctx.mcpReq.requestState() (src/confirm.ts).
      requestState: { verify: verifyRequestState },
    },
  );

  // Step 16: before the first tool, so every tool is limited and audited.
  limitAndAudit(server);

  // Read-only sales tools, scoped to the caller's company. None accepts SQL.
  registerDescribeSchema(server);
  registerAnswerBusinessQuestion(server);
  registerCompareDesigns(server);
  // Step 6: page through orders, and totals by month, product or customer.
  // Step 9: list_orders also names the OrdersTable widget (src/ui/widgets.ts).
  registerListOrders(server);
  registerGetSalesSummary(server);
  // Step 19: the intent-driven dashboard: approved panels the model combines.
  registerShowSalesDashboard(server);
  // Step 8: search by meaning (the question and the products' descriptions are
  // embedded, then compared with pgvector). Both are read-only and scoped to
  // the caller's company, like every other read here.
  registerSearchSalesPolicy(server);
  registerFindProducts(server);
  // Step 19: look a customer up by name, with nothing on screen (the ChatGPT eval).
  registerFindCustomers(server);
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
  // Step 20: the Stripe link where an admin pays. Admins only.
  registerUpgradePlan(server);
  // ...and any member can see the plan and this month's use (never counted).
  registerGetMyPlan(server);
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

  // Step 16: run the scope check for the non-tool methods too, by wrapping the
  // resolver the SDK put on this server. Wrapping keeps one answer for every
  // method: a request whose token is missing the scope it needs is refused
  // with 403 and a WWW-Authenticate naming the scope, before any handler
  // runs, instead of failing somewhere inside one.
  const sdkScopeChallenge = server.resolveScopeChallenge;
  server.resolveScopeChallenge = (context) => sdkScopeChallenge(context) ?? NON_TOOL_SCOPES[context.request.method]?.(context);

  return server;
}
