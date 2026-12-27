import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { APIError, type BetterAuthOptions } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import type { AccessControl } from "better-auth/plugins/access";
import { defaultAc, memberAc } from "better-auth/plugins/organization/access";
import { ORG_CLAIM } from "./claims";
import { fetchClientMetadataResource } from "./cimd-fetch";
import { personalOrgId } from "./roles";
import { READ_SCOPE, WRITE_SCOPE } from "./scopes";

// Everything Better Auth needs, as one function of its inputs. The Worker
// calls it with the D1 binding (src/auth/index.ts), and Better Auth's CLI calls
// it with an in-memory SQLite database (auth.cli.ts) to write the schema.
// Keeping one function means the schema always matches the running config.
export type AuthInputs = {
  database: BetterAuthOptions["database"];
  // Signs and encrypts cookies and tokens. A secret, never in a file in git.
  secret: string;
  // Where this Worker runs, e.g. https://slate.<you>.workers.dev
  // or http://localhost:8787 in `npm run dev`.
  baseURL: string;
  // The OAuth client from Google Cloud. Its redirect URI must be
  // <baseURL>/api/auth/callback/google.
  google: { clientId: string; clientSecret: string };
  // Turn on Dynamic Client Registration, for local testing with the MCP
  // Inspector only. See dcrForLocalDev() in src/auth/index.ts.
  allowDynamicClientRegistration?: boolean;
};

export function buildAuthOptions({
  database,
  secret,
  baseURL,
  google,
  allowDynamicClientRegistration = false,
}: AuthInputs) {
  return {
    database,
    secret,
    baseURL,
    // Better Auth's own routes (sign-in, OAuth, JWKS, ...) live under this path.
    basePath: "/api/auth",

    // The /token route belongs to the jwt() plugin and hands a session's JWT to
    // a browser. Our tokens come from the OAuth flow instead, so it is turned off.
    disabledPaths: ["/token"],

    // Two ways in: Google, or an email and a password. There is no email
    // sender yet, so addresses are not verified and a forgotten password can't
    // be reset. Better Auth keeps only a scrypt hash of the password, and by
    // default it never links a Google sign-in to an unverified password
    // account, so nobody can get into another person's account that way.
    emailAndPassword: { enabled: true, minPasswordLength: 8 },
    socialProviders: {
      google: {
        clientId: google.clientId,
        clientSecret: google.clientSecret,
        prompt: "select_account",
        // We keep a name and an email, nothing more. The photo is dropped here.
        mapProfileToUser: () => ({ image: undefined }),
      },
    },
    // Never save a newer set of Google tokens at the next sign-in (see the
    // account hook below, which drops the first set).
    account: { updateAccountOnSignIn: false },

    // Limits how fast anyone can call the auth routes. Better Auth turns this
    // on only when NODE_ENV is "production", which a Worker never sets, so it is
    // turned on here. The counts live in D1: a Worker's memory isn't shared
    // between instances or kept between requests.
    rateLimit: {
      enabled: true,
      storage: "database",
    },
    advanced: {
      ipAddress: {
        // The caller's address as Cloudflare saw it. Cloudflare sets this
        // header itself, so a client can't fake it the way it can fake
        // X-Forwarded-For, Better Auth's default.
        ipAddressHeaders: ["cf-connecting-ip"],
      },
    },

    plugins: [
      // Signs access tokens as JWTs and publishes the public keys at
      // /api/auth/jwks, so the /mcp route can check a token without a database
      // call. The header option stops it adding a session JWT to every reply.
      jwt({ disableSettingJwtHeader: true }),

      // Orgs and members. Each person has one org of their own, and the plugin's
      // HTTP routes are closed by the hook below.
      organization({
        allowUserToCreateOrganization: false,
        creatorRole: "student",
        // The cast only widens the type: the plugin asks for the general one.
        ac: defaultAc as unknown as AccessControl,
        roles: { student: memberAc },
      }),

      // The OAuth 2.1 authorization server for MCP. It is built on Better
      // Auth's oauthProvider(), so we must not add that plugin as well.
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        // The MCP server's canonical URL. Every token is issued for this
        // audience, and a token for any other audience is refused (RFC 8707).
        resource: `${baseURL}/mcp`,
        // Access tokens live for an hour. The app refreshes them with the
        // refresh token it gets when it asks for offline_access.
        accessTokenExpiresIn: 3600,

        // What a token may be issued for: Better Auth's four defaults plus the
        // server's own two. A client that asks for nothing gets all of them; a
        // client that asks for only mcp:read gets a token the write tools refuse.
        scopes: ["openid", "profile", "email", "offline_access", READ_SCOPE, WRITE_SCOPE],

        // Dynamic Client Registration (DCR) is OFF on the deployed server.
        // Claude and ChatGPT both use CIMD (below), and open DCR would let
        // anyone register a client. Here it is on only for local testing with
        // the MCP Inspector, which can't use CIMD on localhost.
        ...(allowDynamicClientRegistration
          ? {
              allowDynamicClientRegistration: true,
              allowUnauthenticatedClientRegistration: true,
              // Clients that don't say what they are (the Inspector) are
              // treated as native apps, which may use http://localhost redirects.
              clientRegistrationDefaultApplicationType: "infer" as const,
            }
          : {}),

        // Ties each consent, and so each token, to the person's own org. There
        // is nothing to choose, so the page is never shown.
        postLogin: {
          page: "/sign-in",
          shouldRedirect: () => false,
          consentReferenceId: ({ session }) => {
            const orgId = session.activeOrganizationId;
            if (typeof orgId !== "string" || orgId === "") {
              throw new Error("This account has no study space yet. Sign out and sign in again.");
            }
            return orgId;
          },
        },
        // Puts that org in the access token, under a namespaced claim. The
        // server reads the org from the verified token, never from a tool
        // argument. The membership is still checked on every request.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { [ORG_CLAIM]: referenceId } : {}),
      }),

      // Client ID Metadata Documents: an AI app's client ID is the URL of a
      // JSON document describing it, which our server fetches (with our strict
      // Workers fetcher) instead of keeping a registration.
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],

    hooks: {
      // The organization plugin comes with HTTP routes for creating orgs,
      // inviting people and changing roles. Slate has none of those, so every
      // one of them is closed.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path?.startsWith("/organization/")) throw new APIError("NOT_FOUND");
      }),
    },

    databaseHooks: {
      account: {
        create: {
          // We only need Google to say who someone is: its tokens could read
          // their Google profile later, so they are not kept. A password account
          // keeps only its hash.
          before: async (account) => ({
            data: {
              ...account,
              accessToken: null,
              refreshToken: null,
              idToken: null,
              accessTokenExpiresAt: null,
              refreshTokenExpiresAt: null,
            },
          }),
        },
      },
      session: {
        create: {
          // Every session starts in the person's own org, so the OAuth flow
          // knows which org the token is for. A first sign-in creates it here.
          // (A user "after create" hook would be too late: Better Auth creates
          // the first session before it runs.)
          before: async (session, ctx) => {
            // Name and email only: no address or browser name on the session.
            const data = { ...session, ipAddress: null, userAgent: null };
            if (!ctx) return { data };
            const adapter = ctx.context.adapter;
            const orgId = personalOrgId(session.userId);
            const member = () => adapter.findOne({ model: "member", where: [{ field: "userId", value: session.userId }] });
            if (!(await member())) {
              // A second sign-in at the same moment loses the race on a unique
              // key. That is fine, as long as the membership is there after.
              try {
                await adapter.create({
                  model: "organization",
                  data: { id: orgId, name: "My study space", slug: orgId.toLowerCase(), createdAt: new Date() },
                  forceAllowId: true,
                });
                await adapter.create({ model: "member", data: { organizationId: orgId, userId: session.userId, role: "student", createdAt: new Date() } });
              } catch (err) {
                if (!(await member())) throw err;
              }
            }
            return { data: { ...data, activeOrganizationId: orgId } };
          },
        },
      },
    },
  } satisfies BetterAuthOptions;
}
