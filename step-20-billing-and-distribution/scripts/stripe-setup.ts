// Creates the paid plans' products and monthly prices in a Stripe SANDBOX, and
// stores each price ID in the plans table. Run it once per sandbox:
//
//   npm run stripe:setup
//
// It is safe to run again: a price that already exists with the right amount is
// reused. Amounts come from the plans table (db/neon/0021), so a price is
// written down in one place only. One product per plan, because Checkout and
// invoices show the product's name.
import pg from "pg";
import Stripe from "stripe";

const key = process.env.STRIPE_SETUP_KEY ?? "";
if (!/^(rk|sk)_test_/.test(key)) {
  console.error("STRIPE_SETUP_KEY in .env.stripe must be a test-mode key (rk_test_...). Nothing was created.");
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is missing from .env.migrations. Nothing was created.");
  process.exit(1);
}

const stripe = new Stripe(key);
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
db.on("error", (err) => console.error("connection error:", err.message));
await db.connect();
try {
  const { rows: plans } = await db.query<{ plan: string; name: string; price_cents: number }>(
    "SELECT plan, name, price_cents FROM plans WHERE price_cents > 0 ORDER BY price_cents",
  );
  for (const { plan, name, price_cents } of plans) {
    // The lookup key is our own fixed name for the price, the same in every sandbox.
    const lookupKey = `stockroom_${plan}_monthly`;
    const existing = (await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 })).data[0];
    let price = existing;
    if (!price || price.unit_amount !== price_cents || price.currency !== "usd") {
      const product = existing ? existing.product : (await stripe.products.create({ name: `Stockroom ${name}` })).id;
      // Stripe never changes a price's amount: a new one takes over the lookup key.
      price = await stripe.prices.create({
        product: typeof product === "string" ? product : product.id,
        currency: "usd",
        unit_amount: price_cents,
        recurring: { interval: "month" },
        lookup_key: lookupKey,
        transfer_lookup_key: true,
      });
    }
    await db.query("UPDATE plans SET stripe_price_id = $1 WHERE plan = $2", [price.id, plan]);
    console.log(`${name}: $${(price_cents / 100).toFixed(2)} a month, ${price.id} (${price === existing ? "already there" : "created"})`);
  }
} finally {
  await db.end();
}
