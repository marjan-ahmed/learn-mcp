-- 0015: the rows of a bulk import, and the key that stops a retry from
-- creating an order twice (step 12, Queues).
--
-- import_rows holds ONE result per CSV row of an import: imported (with the
-- order it became) or failed (with the reason). Three things read it:
--   - the queue consumer writes it, in the same transaction as the orders;
--   - get_import_status counts it (rows done, rows failed, finished);
--   - the import is finished when it has a result for every row.
-- There are no counters to bump, so a repeated message can't count a row twice:
-- (org_id, import_id, row_no) is the primary key, and the second insert
-- changes nothing (ON CONFLICT DO NOTHING).
--
-- orders.import_id and orders.import_ref say which import and which order_ref
-- of the CSV an order came from. Unique per company, so even two consumers
-- racing on the same message could only create one order.
--
-- Same protection as every business table: org_id on the row, row-level
-- security forced on, one tenant_isolation policy.

ALTER TABLE orders ADD COLUMN IF NOT EXISTS import_id  uuid;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS import_ref text;

-- Both or neither: an order comes from an import with a ref, or from neither.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_import_key_both;
ALTER TABLE orders ADD CONSTRAINT orders_import_key_both
  CHECK ((import_id IS NULL) = (import_ref IS NULL));

CREATE UNIQUE INDEX IF NOT EXISTS orders_org_import_ref
  ON orders (org_id, import_id, import_ref)
  WHERE import_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS import_rows (
  org_id    text    NOT NULL,
  import_id uuid    NOT NULL,
  -- The row's number in the user's CSV (the header is row 1).
  row_no    integer NOT NULL CHECK (row_no >= 2),
  ok        boolean NOT NULL,
  -- The order this row became (a row of a failed order has none).
  order_id  integer,
  -- Why a row failed, in words the user can act on. Never row data from Postgres.
  reason    text    CHECK (reason IS NULL OR char_length(reason) <= 300),
  PRIMARY KEY (org_id, import_id, row_no),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id),
  CHECK (ok = (reason IS NULL))
);

ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON import_rows;
CREATE POLICY tenant_isolation ON import_rows
  AS PERMISSIVE
  FOR ALL
  TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The consumer inserts results and the status tool reads them. Nothing
-- updates or deletes a result.
GRANT SELECT, INSERT ON import_rows TO stockroom_app;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON import_rows FROM stockroom_app;

-- TRUNCATE ignores row-level security, so take it from PUBLIC and the owner
-- too, exactly as 0007 to 0014 do.
REVOKE TRUNCATE ON import_rows FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format('REVOKE TRUNCATE ON import_rows FROM %I', current_user);
END
$$;
