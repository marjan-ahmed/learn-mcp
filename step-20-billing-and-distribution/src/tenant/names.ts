import type { TenantContext } from "./context";

// Names that carry the company (book lesson 18.12).
//
// KV, Durable Objects, caches and logs are one shared namespace per Worker, so
// a name that doesn't start with the company can collide with, or be guessed
// from, another company's entry. These helpers are the only way the server
// builds such a name: the company always comes from the verified tenant
// context, never from tool input.
//
//   tenantKey(ctx, "settings")  ->  org:<orgId>:settings
//   tenantObjectName(ctx)       ->  org:<orgId>:user:<userId>
//   companyObjectName(ctx, "events") -> org:<orgId>:events   (step 15)
//   companyObjectName(ctx)           -> org:<orgId>          (step 20: usage)
// Only the company is read, so background work that holds just a tenant
// envelope ({ orgId, userId, requestId }) can build names too.
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (typeof ctx.orgId !== "string" || ctx.orgId.trim() === "") {
    throw new Error("tenantKey needs a company (orgId) from the verified token.");
  }
  for (const part of parts) {
    if (part === "") {
      throw new Error("tenantKey needs every part to be a non-empty string.");
    }
    // ":" separates the parts. A part containing one would make two different
    // names look the same (tenantKey(ctx, "a:b") and tenantKey(ctx, "a", "b")),
    // so refuse it instead of writing an ambiguous key.
    if (part.includes(":")) {
      throw new Error(`tenantKey part "${part}" contains ":", which would make two different keys look the same.`);
    }
  }
  return ["org", ctx.orgId, ...parts].join(":");
}

// The name of the Durable Object that holds one user's state (step 11). The
// company and user come from the tenant context, never from a tool argument:
// Durable Object names are global, so two companies with the same user ID must
// not land on the same object.
export function tenantObjectName(ctx: TenantContext): string {
  if (typeof ctx.userId !== "string" || ctx.userId === "") {
    throw new Error("tenantObjectName needs a user (userId) from the verified token.");
  }
  return tenantKey(ctx, "user", ctx.userId);
}

// The name of a Durable Object that holds state for a whole company (step 15:
// its event subscriptions). Built from the company only, so every member's
// request and every queue message for that company reaches the same object,
// and no other company's.
// With no purpose the name is just org:<orgId> (step 20: the company's usage
// counter, src/billing/usage.ts), the one object that exists once per company.
export function companyObjectName(ctx: Pick<TenantContext, "orgId">, purpose?: string): string {
  return purpose === undefined ? tenantKey(ctx) : tenantKey(ctx, purpose);
}
