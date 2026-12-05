# Step 04 notes

**Live MCP URL:** https://learn-mcp-step-04.marjanahmed-dev.workers.dev/mcp

The step 03 notes server (tools, the `note://{id}` resource and the `summarize_notes` prompt), copied as a new step. Step 04 puts it behind sign-in with Better Auth and D1, gives every user a company and a role, and keeps each user's notes apart.

## Project defence video

**Link:** (to add)

Covers: it works in Claude, one tool end to end (`create_note`), one tenant-isolation decision (company from the token, scoping the note keys), and one change I made.

## KV for this step

`npm run dev` and `npm test` use a local KV store, so they need nothing. The deployed Worker uses its own namespace, `learn-mcp-step-04-notes` (id in `wrangler.jsonc`), created with `wrangler kv namespace create` before the first deploy. Steps 02 and 03 keep their own namespaces, so no two steps share notes.

## Sign in with your company (SSO)

Added with Better Auth's `@better-auth/sso` plugin (1.7.29), next to `mcp()`, `jwt()`, `organization()` and `cimd()` in `src/auth/options.ts`. A company can register its own identity provider (IdP), such as Okta or Microsoft Entra ID, over OIDC or SAML, and its staff then sign in with their company account.

**How SSO and the connector's sign-in fit together.** Claude and ChatGPT only ever talk to *our* OAuth server (`mcp()`). The company's IdP sits behind our `/sign-in` page, in the browser:

1. The AI app calls `/mcp`, gets a 401, and starts OAuth at our `/api/auth/oauth2/authorize`.
2. Our `/sign-in` page opens. The person enters their work email and chooses **Sign in with your company (SSO)**.
3. We find the company whose verified domain matches the email, and send the browser to that company's IdP. The signed OAuth request travels with it.
4. The IdP checks who they are (password, MFA, whatever the company requires) and sends them back to `/api/auth/sso/callback/<providerId>`. We check the IdP's ID token against its published keys, issuer, audience and expiry.
5. We start a session in that company, and the OAuth flow carries on: consent, then *our* code and *our* access token, made for our `/mcp`.

The IdP's tokens never reach the AI app or `/mcp`. SSO proves who the person is; our server still decides what they may do.

**Our rules stay ours.**
- Everyone who signs in through a company's IdP joins that company as a **member**, never an admin. The IdP can't hand out roles (no `getRole`); a company admin promotes people.
- They get no personal company: the session starts in the IdP's company, so the token's company claim is that company.
- Roles are still read from our membership table on every request, so removing or demoting someone works at once.
- Only an admin of a company can register a provider, and only for that company (`organizationId` is required).
- A provider can't sign anyone in until the company proves it owns the email domain with a DNS TXT record (`domainVerification`). Without this, anyone could register `acme.com` and catch Acme's staff when they type their email.
- Better Auth never trusts the IdP's `email_verified` (`trustEmailVerified` stays off), so an IdP can't take over an existing password account by email.

**Setting up a company (by hand for now, there's no admin page yet).**
1. An admin of the company signs in, then posts to `/api/auth/sso/register` with their session cookie: `providerId`, `issuer`, `domain`, `organizationId` (their company) and `oidcConfig` (client ID and secret from their IdP) or `samlConfig`.
2. OIDC discovery only works for IdP origins Stockroom has approved, listed in `SSO_IDP_ORIGINS` in `wrangler.jsonc`. Otherwise register with `skipDiscovery: true` and the IdP's authorize, token and JWKS URLs.
3. In the IdP, set the redirect URL to `https://learn-mcp-step-04.marjanahmed-dev.workers.dev/api/auth/sso/callback/<providerId>` (SAML: `/api/auth/sso/saml2/sp/acs/<providerId>`).
4. Ask for a verification token at `/api/auth/sso/request-domain-verification`, add the TXT record `_better-auth-token-<providerId>.<domain>`, then call `/api/auth/sso/verify-domain`.

Not yet tried against a real IdP: the tests (`test/sso.test.ts`) use a fake OIDC IdP and mark the domain verified directly in the database. The DNS check uses `node:dns`, which I still have to confirm on the deployed Worker. SAML is bundled but untested.

### Test company: Acme ID

To try SSO for real, `dev/acme-idp/` is a second, small Worker that plays a company IdP: **Acme ID**, built with Better Auth and its `@better-auth/oauth-provider` plugin (OIDC). It is a test tool for this step only, not part of the server.

- URL: https://learn-mcp-step-04-acme-idp.marjanahmed-dev.workers.dev, with its own D1 database (`learn-mcp-step-04-acme-idp`). Only `@acme.test` emails can make an account there.
- At Stockroom, the provider `acme` is registered for the company **Acme** by OIDC discovery, and `SSO_IDP_ORIGINS` lists Acme ID's origin.
- The domain `acme.test` can't have DNS, so I marked it verified by hand in D1 (`domainVerified = 1`). Real DNS verification is still untested.
- A Worker can't fetch another `workers.dev` Worker on the same account by default, so `wrangler.jsonc` sets the `global_fetch_strictly_public` compatibility flag. Without it, OIDC discovery fails with "discovery endpoint not found".
- Acme's admin at Stockroom is `it-admin@acme.test`. Its password and Acme ID's secrets are in `dev/acme-idp/.dev.vars.deployed`, which git ignores.
- Locally: `npm run dev` inside `dev/acme-idp` (port 8795).

Checked live on 2026-12-05: Stockroom sent an `@acme.test` email to Acme ID, the person signed up there, Acme ID sent them back, and Stockroom started a session in the Acme company with the member role.

## Enterprise-Managed Authorization vs SSO

**SSO** is about *signing in*. A person still goes through our OAuth flow in the browser, picks "Sign in with your company", and clicks Allow on our consent page. Each employee connects the server themselves.

**Enterprise-Managed Authorization** (the MCP extension `io.modelcontextprotocol/enterprise-managed-authorization`) is about *who may connect at all*, decided once by the company:
- The employee is already signed in to the AI app with their company IdP.
- The AI app asks the IdP for an **ID-JAG** (Identity Assertion JWT Authorization Grant) for our server, with an RFC 8693 token exchange.
- The IdP checks the company's policy (is this person allowed to use Stockroom from this app?) and issues the ID-JAG, or refuses.
- The AI app sends the ID-JAG straight to our token endpoint. There is no browser redirect, no sign-in page and no consent screen.

So with SSO the employee decides and the IdP only proves identity. With Enterprise-Managed Authorization the company's IdP decides, and our server trusts that decision for a company that has set it up.

### What our auth server would need to accept an ID-JAG

At our token endpoint, `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer` with `assertion=<ID-JAG>`, and the client authenticated (or its CIMD client ID). Then:

1. **Check the JWT is an ID-JAG:** header `typ` is `oauth-id-jag+jwt`.
2. **Trusted issuer:** `iss` is the IdP of a company that has turned this on. That's a per-company setting, like an SSO provider, and needs a verified domain too.
3. **Signature:** check it against that IdP's published keys (its `jwks_uri`), with only the algorithms we allow (RS256, and ES256).
4. **Audience:** `aud` is *our* auth server's issuer (`https://learn-mcp-step-04.marjanahmed-dev.workers.dev/api/auth`), and nothing else.
5. **Expiry:** `exp` hasn't passed, and `iat` isn't in the future. Remember each `jti` until it expires, so an ID-JAG can't be used twice.
6. **Client:** `client_id` in the ID-JAG is the client that is calling.
7. **Resource and scope:** `resource`, if present, is our `/mcp`. Grant at most the scopes it asks for.
8. **Map the person:**
   - Look up the account by IdP and `sub` (the stable ID) first.
   - Only if there is none, match `email` to an existing account. Only do this for a domain the company has verified, because email matching trusts the IdP's admins.
   - The company is the one that registered that IdP. Their role comes from our membership table, as always. A new person joins as a member.
9. **Issue our own token:** the same access token the browser flow gives (our issuer, audience `/mcp`, the company claim), never the ID-JAG itself.
10. **Advertise it:** `authorization_grant_profiles_supported` with `urn:ietf:params:oauth:grant-profile:id-jag`, and `jwt-bearer` in `grant_types_supported`.

Errors: `invalid_grant` for a failed check, `access_denied` if the person or app isn't allowed here, `invalid_client` if the client didn't authenticate.

**Better Auth support: not yet.** Checked on 2026-12-05:
- Better Auth 1.7.29, which we use, has no ID-JAG or JWT-bearer grant. Neither does the newest beta, 1.8.0-beta.12 (`better-auth`, `@better-auth/oauth-provider`, `@better-auth/mcp`).
- Its OAuth Provider docs say token exchange could be added as an extension grant, but none ships.
- So I haven't built it. Writing our own grant on the token endpoint would mean security-critical code outside Better Auth, which is a bigger call than this step.

For comparison, the MCP docs list Cloudflare's `workers-oauth-provider` (experimental, from 0.7.0) and several hosted IdPs (Okta, Auth0, WorkOS, Stytch, Descope and others) as already accepting ID-JAGs.

Sources:
- [MCP: Enterprise-Managed Authorization](https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization)
- [the extension spec](https://github.com/modelcontextprotocol/ext-auth/blob/main/specification/stable/enterprise-managed-authorization/2026-07-28/enterprise-managed-authorization.mdx)
- [IETF draft: Identity Assertion JWT Authorization Grant](https://datatracker.ietf.org/doc/draft-ietf-oauth-identity-assertion-authz-grant/)
- [Better Auth: SSO plugin](https://better-auth.com/docs/plugins/sso)
- [Better Auth: OAuth Provider](https://better-auth.com/docs/plugins/oauth-provider)

## Practice questions

Answered on my own, without AI and without the code open, before opening the answers in the README.

| # | Topic | My answer | Correct answer | Right? |
| --- | --- | --- | --- | --- |
| 1 | First call with no token: which response starts sign-in | B | B | Yes |
| 2 | Valid token whose audience is a different MCP server | C | C | Yes |
| 3 | Where a tool gets the company ID | A | D | No |
| 4 | Admin-only tool called directly by a member | D | A | No |
| 5 | Code tab permission mode for reviewing every diff | B | B | Yes |
| 6 | Guessed note ID in KV: the best fix | C | C | Yes |
| 7 | Preferred way to identify the client (2026-07-28 spec) | A | A | Yes |
| 8 | Stopping Claude Code from reading `.dev.vars` | A | D | No |
| 9 | Why D1 holds auth data only | A | C | No |
| 10 | IT admin decides which employees may connect | A | A | Yes |

Score: 6 / 10. Sections to reread:
- 3: [18.10 Which company is this request for?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/)
- 4: [18.7 What may each person do?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/permission-per-tool/)
- 8: [12.3 Permissions, and plan before you act](https://agentfactory.panaversity.org/building-ai-workers/agentic-coding/permissions-and-plan/)
- 9: [19.1 Why move the data out of the code?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/why-a-database-now/)

## Reflection

- **What I learned:** I learn about the auth for mcp for the very first time, and honestly it was so fantastic and boring at the same time
- **What was hard and how I got past it:** the hard part was the lengthy theory, so I decided to make an agent skill that pre-brief strategy steady so it manages and saves the time 
- **What I will learn next on my own:** How to master the theory and becomes the best AI Judge
