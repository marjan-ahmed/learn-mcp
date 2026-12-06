import { McpServer } from "@modelcontextprotocol/server";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question";
import { registerCompareDesigns } from "./tools/compare-designs";
import { registerDescribeSchema } from "./tools/describe-schema";
import { registerListCompanyMembers } from "./tools/list-company-members";

// The factory the handler calls on every request. It builds a brand-new
// McpServer each time, so nothing from one request can leak into another.
// The sales data lives in Neon Postgres (src/db/client.ts); every query is a
// fixed statement that takes the signed-in user's company as a parameter.
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.1.0",
  });

  // Read-only sales tools, scoped to the caller's company. None accepts SQL.
  registerDescribeSchema(server);
  registerAnswerBusinessQuestion(server);
  registerCompareDesigns(server);
  // Admins only: the handler checks the caller's role on every call.
  registerListCompanyMembers(server);

  return server;
}
