import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { getAuth } from "./auth";
import { acceptInvitationPage } from "./auth/accept-invitation";
import { consentPage, signInPage } from "./auth/pages";
import { selectCompanyPage } from "./auth/select-company";
import { handleEventsQueue } from "./events/consumer";
import { runOutboxRelay } from "./events/relay";
import { handleImportQueue } from "./imports/consumer";
import { createServer } from "./server";
import { resolveTenant } from "./tenant";

// A Durable Object class must be exported from the Worker's entry file, so
// Cloudflare can create instances of it.
export { UserState } from "./state/user-state";
// Step 13: the report Workflow lives in this Worker too (cloudflare.config.ts, exports).
export { SalesReportWorkflow } from "./reports/workflow";
// Step 15: one object per company with its event subscriptions.
export { CompanyEvents } from "./events/company-events";

// Created once, when the Worker starts. The handler itself holds no request
// data: for each request it calls createServer() to get a fresh MCP server.
// It answers only at /mcp (its default route) and returns 404 elsewhere.
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

// The MCP endpoint, behind a token. requireMcpAuth checks the bearer token's
// signature (against our own JWKS), issuer, audience (this server's /mcp URL,
// so a token made for another server is refused) and expiry. With no token or
// a bad one it answers 401 with
//   WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp"
// which is how Claude and ChatGPT find our sign-in.
function protectedMcp(ctx: ExecutionContext) {
  return requireMcpAuth(
    getAuth(),
    async (request, claims) => {
      // Resolve the whole tenant context once: company, user, role (re-read
      // from the membership table on this request), tier and the binding that
      // reaches the company's database, plus an ID that ties every log line of
      // this request together.
      const tenant = await resolveTenant(claims, request.headers.get("cf-ray") ?? "");
      if ("status" in tenant) {
        // A real token, but this user may not use this company (any more).
        return Response.json({ jsonrpc: "2.0", error: { code: -32003, message: tenant.message }, id: null }, { status: tenant.status });
      }
      // The handler hands ctx.props to getMcpAuthContext(), so every tool,
      // resource and prompt handler of this request can call getTenant().
      const ctxWithTenant = {
        waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise),
        passThroughOnException: () => ctx.passThroughOnException(),
        props: tenant,
      } as unknown as ExecutionContext; // only these three members are read
      return mcpHandler(request, env, ctxWithTenant);
    },
    { resource: `${env.BETTER_AUTH_URL}/mcp` },
  );
}

export default {
  // The types are written out: cloudflare.config.ts reads this file's exports to
  // build the Env type, so TypeScript can't infer them from Env itself.
  fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> {
    const { pathname } = new URL(request.url);

    // Better Auth: sign-in, the OAuth endpoints (authorize, token, JWKS) and the
    // discovery documents clients read after a 401:
    //   /.well-known/oauth-protected-resource/mcp  (which auth server guards /mcp)
    //   /.well-known/oauth-authorization-server/api/auth  (that server's endpoints)
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return getAuth().handler(request);
    }

    // The pages Better Auth sends the browser to during sign-in, the company
    // picker for a person in several companies, and the invitation page.
    if (pathname === "/sign-in" && request.method === "GET") return signInPage();
    if (pathname === "/consent" && request.method === "GET") return consentPage(request);
    if (pathname === "/select-company" && request.method === "GET") return selectCompanyPage(request);
    // GET shows the invitation; POST is the confirmed join.
    if (pathname === "/accept-invitation") return acceptInvitationPage(request);

    if (pathname === "/mcp") {
      // CORS preflights carry no token by design, so they skip the check.
      if (request.method === "OPTIONS") return mcpHandler(request, env, ctx);
      return protectedMcp(ctx)(request);
    }

    return new Response("Not Found", { status: 404 });
  },

  // Step 12: Cloudflare calls this with batches from the order-imports queue and
  // from its dead-letter queue (cloudflare.config.ts, triggers). The same Worker
  // that serves /mcp consumes, so the consumer shares the tenant module and RLS.
  // Step 15 adds the events queue and its dead-letter queue: each batch comes
  // from one queue, so route by its name.
  async queue(batch: MessageBatch<unknown>): Promise<void> {
    if (/-events(-dlq)?$/.test(batch.queue)) {
      await handleEventsQueue(batch);
    } else {
      await handleImportQueue(batch);
    }
  },

  // Step 15: the cron trigger (every minute) runs the outbox relay, which
  // re-sends events whose publish after the commit failed.
  async scheduled(_controller: ScheduledController, _env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runOutboxRelay());
  },
} satisfies ExportedHandler<Env>;
