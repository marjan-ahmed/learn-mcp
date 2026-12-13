import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { sso } from "@better-auth/sso";
import { APIError, type BetterAuthOptions } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { ORG_CLAIM } from "./claims";
import { fetchClientMetadataResource } from "./cimd-fetch";
import { READ_SCOPE, WRITE_SCOPE } from "./scopes";

// Everything Better Auth needs, as one function of its inputs. The Worker
// calls it with the D1 binding (src/auth/index.ts), and Better Auth's CLI calls
// it with an in-memory SQLite database (auth.cli.ts) to write the schema.
// Keeping one function means the schema always matches the running config.
export type AuthInputs = {
  database: BetterAuthOptions["database"];
  // Signs and encrypts cookies and tokens. A secret, never in a file in git.
  secret: string;
  // Where this Worker runs, e.g. https://learn-mcp-step-17.<you>.workers.dev
  // or http://localhost:8787 in `npm run dev`.
  baseURL: string;
  // Turn on Dynamic Client Registration, for local testing with the MCP
  // Inspector only. See dcrForLocalDev() in src/auth/index.ts.
  allowDynamicClientRegistration?: boolean;
  // Origins of company identity providers that Stockroom has approved, such
  // as https://acme.okta.com. Registering an OIDC provider by discovery only
  // works for these (see the sso() plugin below). Empty by default.
  trustedIdpOrigins?: string[];
  // How many companies a user belongs to, asked when the OAuth flow decides
  // whether to show the company picker. The Worker passes a D1 query; the
  // Better Auth CLI never runs OAuth, so its default says one company.
  countCompanies?: (userId: string) => Promise<number>;
};

// Every user starts with a company of their own, where they are the admin.
const PERSONAL_COMPANY_ROLE = "admin";

// The role every person gets when they first sign in with their company's
// single sign-on. Never admin: the company's identity provider proves who the
// person is, and our server decides what they may do. A company admin can
// promote someone afterwards.
const SSO_ROLE = "member";

export function buildAuthOptions({
  database,
  secret,
  baseURL,
  allowDynamicClientRegistration = false,
  trustedIdpOrigins = [],
  countCompanies = async () => 1,
}: AuthInputs) {
  return {
    database,
    secret,
    baseURL,
    // Our own origin is always trusted. Approved identity-provider origins are
    // added so the SSO plugin may fetch their OIDC discovery documents.
    trustedOrigins: trustedIdpOrigins,
    // Better Auth's own routes (sign-in, OAuth, JWKS, ...) live under this path.
    basePath: "/api/auth",

    // The /token route belongs to the jwt() plugin and hands a session's JWT to
    // a browser. Our tokens come from the OAuth flow instead, so it is turned off.
    disabledPaths: ["/token"],

    // People sign in with an email address and a password. There is no email
    // service in this step, so addresses are not verified yet.
    emailAndPassword: {
      enabled: true,
      // Hold every new account to a minimum, as Better Auth does by default.
      minPasswordLength: 8,
    },

    // Limits how fast anyone can try passwords and other auth routes (Better
    // Auth's defaults: 3 sign-in attempts per 10 seconds per address, 100
    // requests per 10 seconds on other routes). Better Auth turns this on only
    // when NODE_ENV is "production", which a Worker never sets, so it is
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

      // Companies and roles. Better Auth calls a company an "organization".
      organization({
        // A user's first company is made for them (see databaseHooks below).
        // For now nobody can create another one, so the company a user
        // connects with is always their personal one.
        allowUserToCreateOrganization: false,
        // The creator of a company gets the admin role (Better Auth's default
        // would be "owner"). Our server uses two roles: "admin" and "member".
        creatorRole: PERSONAL_COMPANY_ROLE,
      }),

      // The OAuth 2.1 authorization server for MCP. It is built on Better
      // Auth's oauthProvider(), so we must not add that plugin as well.
      mcp({
        // Our two small pages (added with the /mcp protection in the next
        // prompt): where a signed-out user signs in, and where they approve
        // the AI app.
        loginPage: "/sign-in",
        consentPage: "/consent",
        // The MCP server's canonical URL. Every token is issued for this
        // audience, and a token for any other audience is refused (RFC 8707).
        resource: `${baseURL}/mcp`,
        // Access tokens live for an hour. The app refreshes them with the
        // refresh token it gets when it asks for offline_access.
        accessTokenExpiresIn: 3600,

        // What a token may be issued for. Setting this replaces Better Auth's
        // default list (openid, profile, email, offline_access), so those four
        // are kept and the server's own two are added. A client that asks for
        // nothing gets all of them, which is why Claude and ChatGPT keep
        // working; a client that asks for only mcp:read (a read-only
        // dashboard) gets a token the write tools refuse (step 16, R6).
        // The protected-resource metadata advertises only the two that belong
        // to this resource, not the sign-in scopes.
        scopes: ["openid", "profile", "email", "offline_access", READ_SCOPE, WRITE_SCOPE],

        // Dynamic Client Registration (DCR) is OFF on the deployed server.
        // Claude and ChatGPT both use CIMD (below), and open DCR would let
        // anyone register a client. The spec still allows DCR as a fallback
        // for older clients. Here it is on only for local testing with the MCP
        // Inspector, which registers itself with DCR and can't use CIMD on
        // localhost (a CIMD client ID must be a public https URL).
        ...(allowDynamicClientRegistration
          ? {
              allowDynamicClientRegistration: true,
              allowUnauthenticatedClientRegistration: true,
              // Clients that don't say what they are (the Inspector) are
              // treated as native apps, which may use http://localhost redirects.
              clientRegistrationDefaultApplicationType: "infer" as const,
            }
          : {}),

        // Ties each consent, and so each token, to the company that was active
        // when the user approved. A person in one company has it chosen for
        // them; a person in several is sent to the picker first, because a token
        // speaks for one company and only reconnecting can change it.
        postLogin: {
          page: "/select-company",
          // Runs again while continuing, with isContinuation true: by then the
          // person has chosen, so it must not send them back to the picker.
          shouldRedirect: async ({ session, isContinuation }) => {
            if (isContinuation) return false;
            return (await countCompanies(session.userId)) > 1;
          },
          consentReferenceId: ({ session }) => {
            const orgId = session.activeOrganizationId;
            if (typeof orgId !== "string" || orgId === "") {
              throw new Error("This account has no company yet. Sign out and sign in again.");
            }
            return orgId;
          },
        },
        // Puts that company in the access token, under a namespaced claim. The
        // server reads the company from the verified token, never from a tool
        // argument. The role is NOT put in the token: it is looked up on every
        // request, so a removal or demotion takes effect at once.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { [ORG_CLAIM]: referenceId } : {}),
      }),

      // Client ID Metadata Documents: an AI app's client ID is the URL of a
      // JSON document describing it, which our server fetches (with our strict
      // Workers fetcher) instead of keeping a registration. The MCP 2026-07-28
      // profile also requires client_name and redirect_uris in that document.
      // Single sign-on with a company's own identity provider (Okta, Microsoft
      // Entra ID, Google Workspace...), over OIDC or SAML. How it fits with the
      // connector's sign-in: Claude or ChatGPT still talks only to OUR OAuth
      // server (mcp() above). On our /sign-in page, a person picks "Sign in
      // with your company"; we send them to their company's sign-in, it sends
      // them back to us, we start a session, and the OAuth flow carries on to
      // consent and our own token, made for our /mcp. The company's token never
      // reaches the AI app or /mcp.
      sso({
        // Only company admins may register a provider, and only for their own
        // company: the plugin checks the admin role when organizationId is
        // set, and the hook below makes organizationId required. Every user is
        // the admin of their personal company, so the real gate is the next
        // option: a provider can't be used until its domain is verified.
        providersLimit: 5,
        // A provider can't sign anyone in until the company proves it owns
        // the email domain with a DNS TXT record. Without this, anyone could
        // register "acme.com" and catch Acme's staff when they type their email.
        domainVerification: { enabled: true },
        // Everyone who signs in through a company's provider joins that
        // company, always as a member (no getRole: the IdP can't hand out
        // admin). The session hook below also does this, before the session
        // is created, so the session starts in the right company.
        organizationProvisioning: { defaultRole: SSO_ROLE },
      }),

      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],

    hooks: {
      // A company admin registers their identity provider for their company,
      // never as a free-standing provider with no company.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sso/register") return;
        const orgId = (ctx.body as { organizationId?: unknown } | undefined)?.organizationId;
        if (typeof orgId !== "string" || orgId === "") {
          throw new APIError("BAD_REQUEST", { message: "organizationId is required: register the provider for your company." });
        }
      }),
    },

    databaseHooks: {
      session: {
        create: {
          // Every new session starts in the user's company, so the OAuth flow
          // knows which company the token is for. On a user's very first
          // sign-in they have no company yet, so it is created here, with the
          // user as its admin. (A user "after create" hook would be too late:
          // on sign-up Better Auth creates the first session before it runs.)
          before: async (session, ctx) => {
            if (!ctx) return;
            const adapter = ctx.context.adapter;

            // A sign-in through a company's identity provider (the OIDC
            // callback or the SAML assertion endpoint) belongs to that
            // provider's company. Make the person a member there now, so the
            // session, and the token the AI app gets, are for that company.
            // They get no personal company.
            const providerId = ssoProviderIdFromPath(ctx.path, ctx.params);
            if (providerId) {
              const provider = await adapter.findOne<{ organizationId: string | null }>({
                model: "ssoProvider",
                where: [{ field: "providerId", value: providerId }],
              });
              const orgId = provider?.organizationId;
              if (!orgId) throw new Error("This sign-in provider isn't linked to a company.");
              const existing = await adapter.findOne({
                model: "member",
                where: [
                  { field: "userId", value: session.userId },
                  { field: "organizationId", value: orgId },
                ],
              });
              if (!existing) {
                await adapter.create({
                  model: "member",
                  data: { organizationId: orgId, userId: session.userId, role: SSO_ROLE, createdAt: new Date() },
                });
              }
              return { data: { ...session, activeOrganizationId: orgId } };
            }

            const membership = await adapter.findOne<{ organizationId: string }>({
              model: "member",
              where: [{ field: "userId", value: session.userId }],
            });
            if (membership) {
              return { data: { ...session, activeOrganizationId: membership.organizationId } };
            }

            const user = await adapter.findOne<{ name: string; email: string }>({
              model: "user",
              where: [{ field: "id", value: session.userId }],
            });
            const now = new Date();
            const company = await adapter.create<{ name: string; slug: string; createdAt: Date }, { id: string }>({
              model: "organization",
              data: {
                name: `${user?.name || user?.email || "My"}'s company`,
                // Slugs must be unique, and the user's ID makes it so.
                slug: `personal-${session.userId}`.toLowerCase(),
                createdAt: now,
              },
            });
            await adapter.create({
              model: "member",
              data: { organizationId: company.id, userId: session.userId, role: PERSONAL_COMPANY_ROLE, createdAt: now },
            });
            return { data: { ...session, activeOrganizationId: company.id } };
          },
        },
      },
    },
  } satisfies BetterAuthOptions;
}

// The provider ID in an SSO sign-in route: /sso/callback/:providerId (OIDC) or
// /sso/saml2/sp/acs/:providerId (SAML). Undefined for every other route.
function ssoProviderIdFromPath(path: string | undefined, params: unknown): string | undefined {
  if (!path) return undefined;
  if (!path.startsWith("/sso/callback/") && !path.startsWith("/sso/saml2/sp/acs/")) return undefined;
  const id = (params as { providerId?: unknown } | undefined)?.providerId;
  if (typeof id === "string" && id !== "") return id;
  // Fall back to the last part of the path, in case the route pattern is given.
  const last = path.split("/").pop();
  return last && !last.startsWith(":") ? decodeURIComponent(last) : undefined;
}
