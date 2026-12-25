import { DurableObject, env } from "cloudflare:workers";
import { companyObjectName, type TenantContext } from "../tenant";

// How much of its plan a company has used this month, kept in one Durable
// Object per company, named org:<orgId> (book lesson 17.9).
//
// WHY A DURABLE OBJECT AND NOT A DATABASE ROW. Every tool call counts, from
// every user of the company, at the same moment. A Durable Object takes its
// calls one at a time and has no await between reading a count and writing it,
// so two calls can never both take the last unit. A database row would need a
// lock on every call, and Neon would be on the path of every counted call.
//
// WHAT IT DOES NOT KNOW. The object holds counts, not plans: it has no
// database. The Worker reads the plan (src/billing/enforce.ts) and passes the
// month's limits with every spend, so a plan the webhook just changed applies
// from the next call, and the counts never need to move.
//
// Each month has its own row ("2026-12", UTC), so nothing is reset: a new
// month starts at zero by having no row yet. Rows older than three months are
// deleted.

export type UsageKind = "calls" | "reports" | "importRows";
export type Usage = Record<UsageKind, number>;

export type SpendResult =
  | { ok: true; usage: Usage }
  // `kind` is the first allowance that would be passed; nothing was counted.
  | { ok: false; kind: UsageKind; used: number; limit: number; usage: Usage };

const KINDS: UsageKind[] = ["calls", "reports", "importRows"];
const COLUMN: Record<UsageKind, string> = { calls: "calls", reports: "reports", importRows: "import_rows" };

type Row = { calls: number; reports: number; import_rows: number };

export function monthOf(now: number): string {
  return new Date(now).toISOString().slice(0, 7);
}

// When the count starts again: 00:00 UTC on the first of next month.
export function nextResetAt(now: number): string {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString();
}

export class CompanyUsage extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS usage (
        month       TEXT    PRIMARY KEY,
        calls       INTEGER NOT NULL DEFAULT 0,
        reports     INTEGER NOT NULL DEFAULT 0,
        import_rows INTEGER NOT NULL DEFAULT 0
      );
      -- The last upgrade link shown in a limit message, so a company that keeps
      -- hitting its limit doesn't make a new Stripe Checkout session every time.
      CREATE TABLE IF NOT EXISTS upgrade_link (
        id         INTEGER PRIMARY KEY CHECK (id = 1),
        plan       TEXT    NOT NULL,
        url        TEXT    NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);
  }

  private read(month: string): Usage {
    const row = this.ctx.storage.sql.exec<Row>("SELECT calls, reports, import_rows FROM usage WHERE month = ?", month).toArray()[0];
    return { calls: row?.calls ?? 0, reports: row?.reports ?? 0, importRows: row?.import_rows ?? 0 };
  }

  // Counts `amounts` against `limits`, all or nothing: if any one of them would
  // pass its limit, nothing is counted and the first one that would is named.
  // No await in here, so no other call runs between the check and the write.
  spend(amounts: Partial<Usage>, limits: Usage): SpendResult {
    const now = Date.now();
    const month = monthOf(now);
    const usage = this.read(month);
    for (const kind of KINDS) {
      const amount = amounts[kind] ?? 0;
      if (!Number.isInteger(amount) || amount < 0) throw new Error(`CompanyUsage.spend: ${kind} must be a whole number of 0 or more.`);
      if (amount > 0 && usage[kind] + amount > limits[kind]) return { ok: false, kind, used: usage[kind], limit: limits[kind], usage };
    }
    const next: Usage = { calls: usage.calls + (amounts.calls ?? 0), reports: usage.reports + (amounts.reports ?? 0), importRows: usage.importRows + (amounts.importRows ?? 0) };
    this.ctx.storage.sql.exec(
      `INSERT INTO usage (month, calls, reports, import_rows) VALUES (?, ?, ?, ?)
       ON CONFLICT (month) DO UPDATE SET calls = excluded.calls, reports = excluded.reports, import_rows = excluded.import_rows`,
      month,
      next.calls,
      next.reports,
      next.importRows,
    );
    // Old months are of no use to the plan check.
    this.ctx.storage.sql.exec("DELETE FROM usage WHERE month < ?", monthOf(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() - 3, 1)));
    return { ok: true, usage: next };
  }

  // This month's counts, without counting anything.
  peek(): { month: string; usage: Usage; resetsAt: string } {
    const now = Date.now();
    return { month: monthOf(now), usage: this.read(monthOf(now)), resetsAt: nextResetAt(now) };
  }

  // The upgrade link last shown for `plan`, if it still has at least five
  // minutes to live.
  savedLink(plan: string): string | null {
    const row = this.ctx.storage.sql.exec<{ url: string }>("SELECT url FROM upgrade_link WHERE id = 1 AND plan = ? AND expires_at > ?", plan, Date.now() + 5 * 60_000).toArray()[0];
    return row?.url ?? null;
  }

  saveLink(plan: string, url: string, expiresAt: number): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO upgrade_link (id, plan, url, expires_at) VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET plan = excluded.plan, url = excluded.url, expires_at = excluded.expires_at`,
      plan,
      url,
      expiresAt,
    );
  }

  // Gives back what a start that failed after it was counted (a report whose
  // job couldn't be created, an import that couldn't be queued).
  refund(kind: UsageKind, amount: number): void {
    if (!Number.isInteger(amount) || amount <= 0) return;
    const month = monthOf(Date.now());
    const column = COLUMN[kind];
    this.ctx.storage.sql.exec(`UPDATE usage SET ${column} = max(${column} - ?, 0) WHERE month = ?`, amount, month);
  }

  forgetLink(): void {
    this.ctx.storage.sql.exec("DELETE FROM upgrade_link");
  }
}

// The only way the server reaches a CompanyUsage object. It takes the tenant
// context (built from the verified token), so no tool argument can choose
// whose counter is opened or charged.
export function companyUsage(scope: Pick<TenantContext, "orgId">): DurableObjectStub<CompanyUsage> {
  const namespace = env.COMPANY_USAGE as DurableObjectNamespace<CompanyUsage>;
  return namespace.getByName(companyObjectName(scope));
}
