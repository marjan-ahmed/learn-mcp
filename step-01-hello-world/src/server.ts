import { McpServer } from "@modelcontextprotocol/server";
import { registerGetTime } from "./tools/get-time";
import { registerGreet } from "./tools/greet";

// The factory the handler calls on every request. It builds a brand-new
// McpServer each time, so nothing from one request can leak into another.
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  registerGreet(server);
  registerGetTime(server);

  return server;
}
