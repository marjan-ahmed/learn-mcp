// Step 17: the eval script's own OAuth client, as a Client ID Metadata Document.
//
// `npm run eval:token` (scripts/eval-token.ts) signs a person in to this server
// the way Claude or ChatGPT does, so the eval runs with a real, short-lived
// access token for that person, scoped and audited like any other. With CIMD,
// an app's client ID is the URL of a JSON document describing it; Claude's
// lives on claude.ai, and this one lives here, on the server it signs in to.
//
// It is a public client (no secret: a script on a laptop can't keep one) that
// may only send its codes back to a loopback address on the person's own
// machine, with PKCE. It gets nothing a signed-in person doesn't already have:
// the consent page still names it, and the token carries that person's
// company and role, as for any other client.

export const EVAL_CLIENT_PATH = "/oauth/eval-client.json";
export const EVAL_REDIRECT_URI = "http://127.0.0.1:8976/callback";

export function evalClientDocument(origin: string): Response {
  return Response.json(
    {
      client_id: `${origin}${EVAL_CLIENT_PATH}`,
      client_name: "Stockroom eval script (step 19)",
      redirect_uris: [EVAL_REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: "native",
    },
    { headers: { "cache-control": "max-age=300" } },
  );
}
