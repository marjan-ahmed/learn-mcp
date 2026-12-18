// Step 16: identities for work with no person behind it (AGENTS.md
// "Authority at run time"; book lesson 20.14).
//
// A cron run isn't acting for any user, so it must not borrow one: it runs as
// a named service identity that can do only the few things its job needs, and
// every run is logged under that name. If someone later asks "who deleted
// these outbox rows?", the log says service:outbox-relay, not a person.
//
// "Least scope" here is enforced by the code each job may call, and stated in
// `may`: the relay gets three operations on the event outbox and nothing that
// reads or writes orders, customers, members or settings. It still sets each
// company for row-level security through forTenant, so even its own queries
// can't cross companies.

export type ServiceIdentity = {
  readonly id: `service:${string}`;
  readonly purpose: string;
  readonly may: readonly string[];
};

export const OUTBOX_RELAY: ServiceIdentity = {
  id: "service:outbox-relay",
  purpose: "Re-send order events whose first publish failed, and delete outbox rows past retention.",
  may: ["outbox:read-unpublished", "outbox:prune-expired", "events-queue:send-publish"],
};

// Step 20: Stripe's webhook (src/billing/webhook.ts). No person is behind it: it
// acts on Stripe's signature, and only on the paying company's plan. The admin
// who paid may have left since; the company still gets what it paid for.
export const STRIPE_WEBHOOK: ServiceIdentity = {
  id: "service:stripe-webhook",
  purpose: "Set a company's plan to match its Stripe subscription.",
  may: ["billing:find-company", "billing:write-plan"],
};

// One structured log line per service action, marked audit: true so it can be
// found in Workers Logs, with the same actor fields as an audit_log row. An
// action that changed a company's data also writes a row (src/audit.ts).
export function auditService(identity: ServiceIdentity, action: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ audit: true, event: action, actor: identity.id, actor_type: "service", tool: `cron:${identity.id.slice("service:".length)}`, ...fields }));
}
