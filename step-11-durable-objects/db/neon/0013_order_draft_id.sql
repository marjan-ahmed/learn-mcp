-- 0013: which draft an order came from (step 11, draft orders).
--
-- submit_draft saves the order here and only then clears the draft in the
-- user's Durable Object. Those are two different stores, so no transaction
-- covers both: if the network fails in between, the draft is still there and
-- the user submits it again. The draft's ID, stored on the order, is how that
-- second call finds the order already saved instead of saving another.
--
-- Nullable: orders from create_order and from the demo data have no draft.
-- Unique per company, and only where there is one.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS draft_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS orders_org_draft_id
  ON orders (org_id, draft_id)
  WHERE draft_id IS NOT NULL;
