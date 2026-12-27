// The manual JazzCash path. Run it only after YOU have seen the money in your own
// JazzCash account: a screenshot is not proof.
//
//   npm run pass:add -- --account <code> --transaction <JazzCash ID>
//   npm run pass:add -- --account <code> --transaction <JazzCash ID> --plan tutor_seats --seats 5
//
// The account code is in the student's get_my_plan answer. It writes to the live
// database, as the owner, in one transaction. A transaction ID works once.
import { parseArgs } from "node:util";
import pg from "pg";

const { values } = parseArgs({
  options: { account: { type: "string" }, transaction: { type: "string" }, plan: { type: "string", default: "monthly" }, seats: { type: "string", default: "1" } },
});
const account = values.account?.trim() ?? "";
const transaction = values.transaction?.replace(/\s/g, "").toUpperCase() ?? "";
const seats = Number(values.seats);
if (!account || !/^[A-Z0-9]{6,40}$/.test(transaction)) throw new Error("Give --account and --transaction (6 to 40 letters or digits).");
if (values.plan !== "monthly" && values.plan !== "tutor_seats") throw new Error("--plan is monthly or tutor_seats.");
if (!Number.isInteger(seats) || seats < 1 || seats > 50) throw new Error("--seats is 1 to 50.");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set.");

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT pg_advisory_xact_lock(hashtext('slate:manual:' || $1))", [transaction]);
  // An account that has used Slate has audit rows, so a mistyped code stops here.
  const who = (await client.query<{ org_id: string }>("SELECT org_id FROM audit_log WHERE user_id = $1 LIMIT 1", [account])).rows[0];
  if (!who) throw new Error("No account with that code has used Slate. Check the code.");
  const used = await client.query("SELECT 1 FROM org_passes WHERE source = 'manual' AND reference = $1 UNION ALL SELECT 1 FROM seats WHERE reference = $1", [transaction]);
  if (used.rowCount) throw new Error("That transaction ID was already used. Nothing was changed.");

  if (values.plan === "tutor_seats") {
    const { rowCount } = await client.query("SELECT add_seats($1, $2, $3, $4)", [who.org_id, account, transaction, seats]);
    await client.query("COMMIT");
    console.log(`Added ${rowCount} seat codes. The tutor sees them in get_my_plan.`);
  } else {
    const { rows } = await client.query<{ until: Date }>("SELECT add_pass($1, 'monthly', 'manual', $2) AS until", [who.org_id, transaction]);
    await client.query("COMMIT");
    console.log(`Added 30 days. The plan runs until ${rows[0]!.until.toISOString()}.`);
  }
} catch (err) {
  await client.query("ROLLBACK").catch(() => {});
  throw err;
} finally {
  await client.end();
}
