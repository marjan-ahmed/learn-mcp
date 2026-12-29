// npm run funnel
//
// How many students get from a first short test to paying. Counts only: it never
// prints a name, an email or an account code. It reads the live database as the
// owner and changes nothing.
//
//   npm run funnel -- --without <your account code>   leaves your own testing out
//
// The account code is in your get_my_plan answer. Give --without more than once
// for more accounts.
import { parseArgs } from "node:util";
import pg from "pg";

const { values } = parseArgs({ options: { without: { type: "string", multiple: true, default: [] } } });
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set.");

// Each part: one row for a person, with the first time they did it.
const FIRST = {
  "Finished a first short test": "SELECT user_id, min(finished_at) AS at FROM practice_states WHERE tests_finished > 0 GROUP BY user_id",
  "Started checkout": "SELECT user_id, min(created_at) AS at FROM checkouts WHERE plan = 'monthly' GROUP BY user_id",
  // A pass comes from Safepay or from npm run pass:add. A seat was paid for by a
  // teacher, and a refunded payment is not a payer.
  "Paid": `SELECT user_id, min(at) AS at FROM (
             SELECT p.user_id, p.settled_at AS at FROM payments p JOIN checkouts c USING (checkout_id) WHERE c.plan = 'monthly' AND p.status = 'paid'
             UNION ALL
             SELECT (SELECT a.user_id FROM audit_log a WHERE a.org_id = o.org_id LIMIT 1), o.starts_at FROM org_passes o WHERE o.source = 'manual' AND o.plan = 'monthly' AND o.revoked_at IS NULL
           ) x GROUP BY user_id`,
} as const;

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query("BEGIN READ ONLY");
  const row = async (sql: string, args: unknown[]) => (await client.query<{ week: number; month: number; ever: number }>(sql, args)).rows[0]!;
  const table: Record<string, { "last 7 days": number; "last 30 days": number; "ever": number }> = {};
  const add = (name: string, r: { week: number; month: number; ever: number }) => (table[name] = { "last 7 days": r.week, "last 30 days": r.month, ever: r.ever });
  const people = (sql: string) =>
    row(
      `SELECT count(*) FILTER (WHERE at > now() - interval '7 days')::int AS week, count(*) FILTER (WHERE at > now() - interval '30 days')::int AS month, count(*)::int AS ever
         FROM (${sql}) f WHERE user_id IS NULL OR user_id <> ALL ($1)`,
      [values.without],
    );
  add("Finished a first short test", await people(FIRST["Finished a first short test"]));
  add(
    "Saw the plans (views)",
    await row(
      `SELECT coalesce(sum(views) FILTER (WHERE day > d - 7), 0)::int AS week, coalesce(sum(views) FILTER (WHERE day > d - 30), 0)::int AS month, coalesce(sum(views), 0)::int AS ever
         FROM page_counts, (SELECT (now() AT TIME ZONE 'Asia/Karachi')::date AS d) t WHERE page = 'plans'`,
      [],
    ),
  );
  add("Started checkout", await people(FIRST["Started checkout"]));
  add("Paid", await people(FIRST["Paid"]));
  await client.query("COMMIT");

  console.table(table);
  console.log("Each student is counted once, on the day they first did it. The plans line counts views on the home page, at most one a day for each browser, because the website doesn't know who is a student.");
  console.log("Payments made while Slate is in test mode are test payments, not money. Check Safepay for real ones.");
  console.log("A student who deletes their study records drops out of the first line.");
} finally {
  await client.end();
}
