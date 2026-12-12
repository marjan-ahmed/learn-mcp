-- Better Auth's rate-limit counters (rateLimit.storage = "database" in
-- src/auth/options.ts). Generated with `npx auth generate --config auth.cli.ts`
-- and taken from the difference with 0001.
create table "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);
