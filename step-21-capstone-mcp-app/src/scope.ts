import { requireScopes, type RegisteredTool, type ScopeChallengeHandler } from "@modelcontextprotocol/server";
import { READ_SCOPE, WRITE_SCOPE } from "./auth/scopes";

// The per-tool scope check (step 16, risk R6 in SECURITY.md).
//
// requireScopes() builds a handler the SDK runs BEFORE a tool's own handler,
// on tools/call. If the token's scopes don't include every scope named here,
// the request is refused at the transport:
//
//   HTTP/1.1 403 Forbidden
//   WWW-Authenticate: Bearer error="insufficient_scope" scope="mcp:write" ...
//
// and the tool body never runs, so a read-only token cannot reach a write
// even for a moment.
//
// What it checks is exactly that one thing: the scopes carried by the token
// this server has already verified. It does not know who the caller is, which
// company they belong to, or what role they hold here — those come from the
// database on every request (requireAdmin, src/tools/require-admin.ts), and
// a scope is no substitute for a role. It also stays silent when a request
// carries no auth info at all, which is why src/index.ts always attaches one.
export function readScope(): ScopeChallengeHandler {
  return requireScopes(READ_SCOPE);
}

export function writeScope(): ScopeChallengeHandler {
  return requireScopes(WRITE_SCOPE);
}

// The same check for a tool registered by registerAppTool() (the MCP Apps
// tools, step 9 onward): its config type has no scopeChallenge field, so the
// challenge is set on the tool after it is registered. Both routes end up on
// the same tool, and the SDK reads the same field either way.
export function scopeAppTool(tool: RegisteredTool, challenge: ScopeChallengeHandler): RegisteredTool {
  tool.update({ scopeChallenge: challenge });
  return tool;
}
