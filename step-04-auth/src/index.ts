import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { getAuth } from "./auth";
import { resolveCaller } from "./auth/caller";
import { consentPage, signInPage } from "./auth/pages";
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
      const caller = await resolveCaller(claims);
      if ("status" in caller) {
        // A real token, but this user may not use this company (any more).
        return Response.json({ jsonrpc: "2.0", error: { code: -32003, message: caller.message }, id: null }, { status: caller.status });
      }
      // The handler hands ctx.props to getMcpAuthContext(), so every tool,
      // resource and prompt handler of this request can call getCaller().
      const ctxWithCaller = {
        waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise),
        passThroughOnException: () => ctx.passThroughOnException(),
        props: caller,
      } as unknown as ExecutionContext; // only these three members are read
      return mcpHandler(request, env, ctxWithCaller);
    },
    { resource: `${env.BETTER_AUTH_URL}/mcp` },
  );
}

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    // Better Auth: sign-in, the OAuth endpoints (authorize, token, JWKS) and the
    // discovery documents clients read after a 401:
    //   /.well-known/oauth-protected-resource/mcp  (which auth server guards /mcp)
    //   /.well-known/oauth-authorization-server/api/auth  (that server's endpoints)
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return getAuth().handler(request);
    }

    // The pages Better Auth sends the browser to during sign-in.
    if (pathname === "/sign-in" && request.method === "GET") return signInPage();
    if (pathname === "/consent" && request.method === "GET") return consentPage();

    if (pathname === "/mcp") {
      // CORS preflights carry no token by design, so they skip the check.
      if (request.method === "OPTIONS") return mcpHandler(request, env, ctx);
      return protectedMcp(ctx)(request);
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
