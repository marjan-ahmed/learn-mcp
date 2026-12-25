-- Company identity providers for single sign-on (the @better-auth/sso plugin
-- in src/auth/options.ts). Generated with `npx auth generate --config auth.cli.ts`
-- and taken from the difference with 0001 and 0002.
create table "ssoProvider" ("id" text not null primary key, "issuer" text not null, "oidcConfig" text, "samlConfig" text, "userId" text not null references "user" ("id") on delete cascade, "providerId" text not null unique, "organizationId" text, "domain" text not null, "domainVerified" integer);
