import type { JWTPayload } from "jose";

// The two scopes a token for this server can carry (step 16, risk R6 in
// SECURITY.md). Everything that reads asks for READ_SCOPE, everything that
// changes data asks for WRITE_SCOPE, and the admin tools keep their role
// check in the database on top of it: a scope says what a token was issued
// for, a role says what this person may do in this company today.
//
// The names are chosen to be server-specific, so a token minted for another
// server can never satisfy them by accident, and they satisfy OAuth's
// scope-token grammar (letters, digits and ":").
export const READ_SCOPE = "mcp:read";
export const WRITE_SCOPE = "mcp:write";

// What the 401 challenge advertises, so a client asks for both before it
// starts (MCP authorization, "Scope Selection Strategy"). A client that
// asks for only mcp:read gets a read-only token, and the write tools refuse
// it with a 403 that names the scope it is missing.
export const CHALLENGE_SCOPES: readonly string[] = [READ_SCOPE, WRITE_SCOPE];

// The scopes on a verified access token, from its `scope` claim ("mcp:read
// mcp:write"). A token with no scope claim has no scopes: it can do nothing
// that is scoped, rather than everything.
export function scopesFromClaims(claims: JWTPayload): string[] {
  if (typeof claims.scope !== "string") return [];
  return claims.scope.split(" ").filter((scope) => scope !== "");
}
