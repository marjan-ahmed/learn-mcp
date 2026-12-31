import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import type { JWTPayload } from "jose";
import { authForSignIn, getAuth, googleEnabled } from "./auth";
import { consentPage, signInPage } from "./auth/pages";
import { ICON_PATH, LEGACY_ICON_PATH, SITE_URL, iconResponse } from "./auth/layout";
import { fontResponse } from "./auth/fonts";
import { CHALLENGE_SCOPES, scopesFromClaims } from "./auth/scopes";
import { EVAL_CLIENT_PATH, evalClientDocument } from "./auth/eval-client";
import { payRoute } from "./billing/page";
import { safepayWebhook } from "./billing/webhook";
import { PROFILE_FIELDS, profileRoute } from "./profile-web";
import { PLANS_VIEW_PATH, plansView } from "./plans-view";
import { createServer } from "./server";
import { resolveTenant } from "./tenant";

// Created once, when the Worker starts. The handler itself holds no request
// data: for each request it calls createServer() to get a fresh MCP server.
// It answers only at /mcp (its default route) and returns 404 elsewhere.
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

// The most a /mcp request body may be (see the check in fetch below).
const MAX_MCP_BODY_BYTES = 100_000;

// The MCP endpoint, behind a token. requireMcpAuth checks the bearer token's
// signature (against our own JWKS), issuer, audience (this server's /mcp URL,
// so a token made for another server is refused) and expiry. With no token or
// a bad one it answers 401 with
//   WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp"
// which is how Claude and ChatGPT find our sign-in. The challenge also names
// the scopes this server's tools ask for, so a client asks for them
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
      // Resolve the whole tenant context once: org, user and role (re-read from
      // the member table on this request), plus an ID that ties every log line
      // of this request together.
      const tenant = await resolveTenant(claims, request.headers.get("cf-ray") ?? "");
      if ("status" in tenant) {
        // A real token, but this user may not use this org (any more).
        return Response.json({ jsonrpc: "2.0", error: { code: -32003, message: tenant.message }, id: null }, { status: tenant.status });
      }
      // The handler hands ctx.props to getMcpAuthContext(), so every tool,
      // resource and prompt handler of this request can call getTenant().
      // ctx.auth is the second thing it hands over: the verified token's
      // scopes, which the per-tool requireScopes check reads.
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

const WEBSITE_PATHS = new Set(["/", "/docs", "/privacy", "/terms", "/support"]);

export default {
  // The types are written out: cloudflare.config.ts reads this file's exports to
  // build the Env type, so TypeScript can't infer them from Env itself.
  fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);

    // Better Auth: sign-in, the OAuth endpoints (authorize, token, JWKS) and the
    // discovery documents clients read after a 401:
    //   /.well-known/oauth-protected-resource/mcp  (which auth server guards /mcp)
    //   /.well-known/oauth-authorization-server/api/auth  (that server's endpoints)
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      // /api/auth/oauth2/* fetches client documents (authForSignIn says why it's
      // a new instance); discovery documents and the rest can share one.
      return (pathname.startsWith("/api/auth/oauth2/") ? authForSignIn() : getAuth()).handler(request);
    }

    // The website is on Cloudflare Pages. Its old addresses here lead to it.
    if (request.method === "GET") {
      if (WEBSITE_PATHS.has(pathname)) return Response.redirect(`${SITE_URL}${pathname}`, 302);
      if (pathname === ICON_PATH) return iconResponse();
      if (pathname === LEGACY_ICON_PATH) return Response.redirect(new URL(ICON_PATH, request.url).toString(), 302);
      if (pathname.startsWith("/fonts/")) return fontResponse(pathname);
    }

    // The pages Better Auth sends the browser to during sign-in.
    if (pathname === "/sign-in" && request.method === "GET") return signInPage(googleEnabled(), searchParams.get("client_id"));
    if (pathname === "/consent" && request.method === "GET") return consentPage(PROFILE_FIELDS, searchParams.get("client_id"));
    if (pathname === "/api/profile" && (request.method === "GET" || request.method === "POST")) return profileRoute(request, env.BETTER_AUTH_URL);
    // Paying, outside the chat. Neither route has a signed-in person: the link
    // holds an ID nobody can guess, and the webhook is signed by Safepay.
    if (pathname === "/billing/safepay/webhook") return safepayWebhook(request);
    if (pathname.startsWith("/pay/")) return payRoute(request);
    if (pathname === PLANS_VIEW_PATH) return plansView(request);
    // The eval script's client document (src/auth/eval-client.ts).
    if (pathname === EVAL_CLIENT_PATH && request.method === "GET") return evalClientDocument(env.BETTER_AUTH_URL);

    if (pathname === "/mcp") {
      // CORS preflights carry no token by design, so they skip the check.
      if (request.method === "OPTIONS") return mcpHandler(request, env, ctx);
      // Refuse an oversized body before anything
      // reads it, token check included. No real call comes close.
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
} satisfies ExportedHandler<Env>;
