import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import type { JWTPayload } from "jose";
import { getAuth } from "./auth";
import { acceptInvitationPage } from "./auth/accept-invitation";
import { consentPage, signInPage } from "./auth/pages";
import { selectCompanyPage } from "./auth/select-company";
import { CHALLENGE_SCOPES, scopesFromClaims } from "./auth/scopes";
import { billingCancelledPage, billingDonePage } from "./billing/pages";
import { stripeWebhook } from "./billing/webhook";
import { handleEventsQueue } from "./events/consumer";
import { EVAL_CLIENT_PATH, evalClientDocument } from "./auth/eval-client";
import { runOutboxRelay } from "./events/relay";
import { handleImportQueue } from "./imports/consumer";
import { createServer } from "./server";
import { resolveTenant } from "./tenant";
import { withSpan } from "./observability";

// A Durable Object class must be exported from the Worker's entry file, so
// Cloudflare can create instances of it.
export { UserState } from "./state/user-state";
// Step 13: the report Workflow lives in this Worker too (cloudflare.config.ts, exports).
export { SalesReportWorkflow } from "./reports/workflow";
// Step 15: one object per company with its event subscriptions.
export { CompanyEvents } from "./events/company-events";
export { CompanyUsage } from "./billing/usage";

// Created once, when the Worker starts. The handler itself holds no request
// data: for each request it calls createServer() to get a fresh MCP server.
// It answers only at /mcp (its default route) and returns 404 elsewhere.
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

// Step 16: the most a /mcp request body may be (see the check in fetch below).
const MAX_MCP_BODY_BYTES = 1_000_000;

// The MCP endpoint, behind a token. requireMcpAuth checks the bearer token's
// signature (against our own JWKS), issuer, audience (this server's /mcp URL,
// so a token made for another server is refused) and expiry. With no token or
// a bad one it answers 401 with
//   WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp"
// which is how Claude and ChatGPT find our sign-in. The challenge also names
// the scopes this server's tools ask for (step 16), so a client asks for them
// up front instead of meeting the first one at a 403.

// The client the token was issued to (RFC 8707 puts it in client_id, RFC 9068
// in azp). It is informational for handlers, but it must be a non-empty
// string: the agents wrapper drops the whole auth info, scope checks and all,
// when it is missing, so an empty value would turn the scope check off.
function clientOf(claims: JWTPayload): string {
  for (const key of ["client_id", "azp"] as const) {
    const value = claims[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return "unknown-client";
}

// What the SDK's scope challenge reads: the token, its audience, its scopes,
// its client and its expiry (Unix seconds, the units AuthInfo uses). Built
// only from claims requireMcpAuth has already verified, so it can only repeat
// what the token says, never widen it.
//
// This is the part the SDK leaves to us: requireScopes compares the scopes it
// is given with the scopes on this object, and the SDK never builds the
// object itself — a handler passes it through exactly as it receives it.
// Leave it out and the check sees no scopes and stays silent, so it is
// attached here, where the token has just been checked.
function authInfoFor(request: Request, claims: JWTPayload): {
  token: string;
  audience: string;
  scope: string[];
  clientId: string;
  expiresAt?: number;
} {
  const header = request.headers.get("authorization");
  if (header === null || !/^Bearer /i.test(header)) {
    // The gate has just required a bearer token, so this is a bug in the
    // wiring rather than something a client did.
    throw new Error("/mcp ran without a bearer token");
  }
  return {
    token: header.slice(7),
    audience: `${env.BETTER_AUTH_URL}/mcp`,
    scope: scopesFromClaims(claims),
    clientId: clientOf(claims),
    ...(typeof claims.exp === "number" ? { expiresAt: claims.exp } : {}),
  };
}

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
      // ctx.auth is the second thing it hands over: the verified token's
      // scopes, which the per-tool requireScopes check reads (step 16).
      const ctxWithTenant = {
        waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise),
        passThroughOnException: () => ctx.passThroughOnException(),
        props: tenant,
        auth: authInfoFor(request, claims),
      } as unknown as ExecutionContext; // only these three members plus auth are read
      return mcpHandler(request, env, ctxWithTenant);
    },
    {
      resource: `${env.BETTER_AUTH_URL}/mcp`,
      challengeScopes: CHALLENGE_SCOPES,
    },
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
    // Step 17: the eval script's client document (src/auth/eval-client.ts).
    if (pathname === EVAL_CLIENT_PATH && request.method === "GET") return evalClientDocument(env.BETTER_AUTH_URL);

    // Step 20: Stripe reports payments here (its signature is the only proof of
    // who is calling), and sends the browser to one of these pages afterwards.
    if (pathname === "/stripe/webhook") return stripeWebhook(request);
    if (pathname === "/billing/done" && request.method === "GET") return billingDonePage();
    if (pathname === "/billing/cancelled" && request.method === "GET") return billingCancelledPage();

    if (pathname === "/mcp") {
      // CORS preflights carry no token by design, so they skip the check.
      if (request.method === "OPTIONS") return mcpHandler(request, env, ctx);
      // Step 16 (SECURITY.md R8): refuse an oversized body before anything
      // reads it, token check included. The largest real call (a 200 KB CSV,
      // JSON-escaped) fits easily.
      const length = Number(request.headers.get("content-length") ?? "0");
      if (length > MAX_MCP_BODY_BYTES) {
        return Response.json(
          { jsonrpc: "2.0", error: { code: -32600, message: `The request body is over ${MAX_MCP_BODY_BYTES} bytes. Send less in one call.` }, id: null },
          { status: 413 },
        );
      }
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
    // Step 17: one span per batch, named by queue, with its size.
    await withSpan("queue.consume", { "queue.name": batch.queue, "queue.messages": batch.messages.length }, async () => {
      if (/-events(-dlq)?$/.test(batch.queue)) {
        await handleEventsQueue(batch);
      } else {
        await handleImportQueue(batch);
      }
    });
  },

  // Step 15: the cron trigger (every hour) runs the outbox relay, which
  // re-sends events whose publish after the commit failed.
  async scheduled(_controller: ScheduledController, _env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runOutboxRelay());
  },
} satisfies ExportedHandler<Env>;
