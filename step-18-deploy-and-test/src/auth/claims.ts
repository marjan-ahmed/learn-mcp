// The custom claim in our access tokens that carries the company (Better Auth
// calls it an organization) the user connected with. It is namespaced, as
// RFC 9068 recommends, so it can never clash with a standard claim.
// Step 5's tenant code reads the company from this claim, never from a tool
// argument.
export const ORG_CLAIM = "urn:learn-mcp:org_id";
