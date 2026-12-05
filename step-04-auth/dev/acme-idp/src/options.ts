import { oauthProvider } from "@better-auth/oauth-provider";
import { APIError, type BetterAuthOptions } from "better-auth";
import { jwt } from "better-auth/plugins";

// Acme ID's Better Auth setup: an OpenID Connect provider, like the one a
// real company gets from Okta or Microsoft Entra ID. Step 04 trusts it for
// people with an @acme.test email.
export type AcmeInputs = {
  database: BetterAuthOptions["database"];
  secret: string;
  baseURL: string;
  emailDomain: string;
};

export function buildAcmeOptions({ database, secret, baseURL, emailDomain }: AcmeInputs) {
  return {
    database,
    secret,
    baseURL,
    basePath: "/api/auth",
    disabledPaths: ["/token"],

    // Acme staff sign in with an email and password here. (A real IdP would
    // add multifactor sign-in; that's the company's choice, not Stockroom's.)
    emailAndPassword: { enabled: true, minPasswordLength: 8 },

    rateLimit: { enabled: true, storage: "database" },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },

    plugins: [
      // Signs ID tokens and publishes the public keys at /api/auth/jwks,
      // which step 04 uses to check them.
      jwt({ disableSettingJwtHeader: true }),

      // The OpenID Connect provider: /api/auth/oauth2/authorize, /token,
      // /userinfo and the discovery document.
      oauthProvider({
        loginPage: "/sign-in",
        consentPage: "/consent",
        scopes: ["openid", "profile", "email", "offline_access"],
        // Only clients Acme's IT creates (POST /setup/stockroom-client).
        allowDynamicClientRegistration: false,
      }),
    ],

    databaseHooks: {
      user: {
        create: {
          // Only Acme staff can have an Acme account.
          before: async (user) => {
            if (!user.email.toLowerCase().endsWith(`@${emailDomain}`)) {
              throw new APIError("BAD_REQUEST", { message: `Acme ID is only for @${emailDomain} email addresses.` });
            }
          },
        },
      },
    },
  } satisfies BetterAuthOptions;
}
