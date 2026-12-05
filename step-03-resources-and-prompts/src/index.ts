import { createMcpHandler } from "agents/mcp/server";
import { onNotesChanged } from "./notes/events";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler itself holds no request
// data: for each request it calls createServer() to get a fresh MCP server.
// It answers only at /mcp (its default route) and returns 404 elsewhere.
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

// When a note is saved or deleted, send notifications/resources/list_changed.
// The handler publishes it on an in-memory bus, so it reaches only clients that
// hold a subscriptions/listen stream open on this same Worker instance. Another
// instance, or a client that isn't listening, never hears it, and that is fine
// here: clients call resources/list again when they need the list anyway.
// Delivering events to every client reliably is step 15 (Events).
onNotesChanged(() => mcpHandler.notify.resourcesChanged());

export default {
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
