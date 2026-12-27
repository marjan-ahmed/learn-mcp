// The custom claim in our access tokens that carries the user's own
// org. It is namespaced, as
// RFC 9068 recommends, so it can never clash with a standard claim.
// The tenant code reads the org from this claim, never from a tool
// argument.
export const ORG_CLAIM = "urn:learn-mcp:org_id";
