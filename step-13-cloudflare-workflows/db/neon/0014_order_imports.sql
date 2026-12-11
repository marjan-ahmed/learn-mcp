-- 0014: bulk order imports (step 12, Queues).
--
-- bulk_import_orders records ONE row here per import before it puts any
-- message on the queue, so get_import_status (and the queue consumer, which
-- runs later in a different request) has something to look up. The rows of the
-- import and the orders they become are added by the consumer's migration.
--
-- status: queued    the tool saved this row and sent the batches
--         running   the consumer has started on it
--         finished  every row has a result
--         refused   the consumer stopped it (the user who started it lost the
--                   right to import before it ran); refused_reason says why
--         failed    the batches could not be queued (or gave up); the reason says why
--
-- Same protection as every business table: org_id on the row, row-level
-- security forced on, one tenant_isolation policy for everyone.

CREATE TABLE IF NOT EXISTS imports (
  org_id         text        NOT NULL,
  import_id      uuid        NOT NULL,
  -- The user id from the verified token. The consumer re-checks that this user
  -- is STILL a member with the right role before it writes anything.
  started_by     text        NOT NULL,
  -- The request that started it (cf-ray), to tie logs together.
  request_id     text        NOT NULL,
  status         text        NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'finished', 'refused', 'failed')),
  total_rows     integer     NOT NULL CHECK (total_rows > 0),
  total_orders   integer     NOT NULL CHECK (total_orders > 0),
  total_batches  integer     NOT NULL CHECK (total_batches > 0),
  refused_reason text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  PRIMARY KEY (org_id, import_id)
);

ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON imports;
CREATE POLICY tenant_isolation ON imports
  AS PERMISSIVE
  FOR ALL
  TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The tool inserts, the consumer updates the status. No tool deletes an import.
GRANT SELECT, INSERT, UPDATE ON imports TO stockroom_app;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON imports FROM stockroom_app;

-- TRUNCATE ignores row-level security, so take it from PUBLIC and the owner
-- too, exactly as 0007 to 0012 do.
REVOKE TRUNCATE ON imports FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format('REVOKE TRUNCATE ON imports FROM %I', current_user);
END
$$;
