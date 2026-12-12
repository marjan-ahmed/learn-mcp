-- 0016: sales reports built by the generate_sales_report Workflow (step 13).
--
-- One row per run. report_id is also the Workflow instance ID, so the row and
-- the run can always be found from each other. started_by is the user who owns
-- the report. The row outlives the Workflow's own history, which the Workers
-- Free plan keeps for only 3 days after a run ends.
--
-- status: queued             saved, the Workflow has not started its first step
--         running            reading the year's orders
--         ready              totals saved
--         awaiting_approval  waiting for an admin (prompt 5)
--         published          approved and published (prompt 5)
--         refused            someone lost the right to continue; error says why
--         failed             a step used up its retries; error says why
--
-- Same protection as every business table: org_id in the key, row-level
-- security forced on, one tenant_isolation policy.

CREATE TABLE IF NOT EXISTS reports (
  org_id        text        NOT NULL,
  report_id     uuid        NOT NULL,
  started_by    text        NOT NULL,
  request_id    text        NOT NULL,
  year          integer     NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  status        text        NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'ready', 'awaiting_approval', 'published', 'refused', 'failed')),
  current_step  text,
  -- The highest order number when the run started. Pages stop here, so orders
  -- created while the report runs can't move the page boundaries.
  max_order_id  integer,
  report        jsonb,
  error         text,
  approved_by   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  published_at  timestamptz,
  PRIMARY KEY (org_id, report_id)
);

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON reports;
CREATE POLICY tenant_isolation ON reports
  AS PERMISSIVE
  FOR ALL
  TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- A tool inserts, the Workflow updates. Nothing in the server deletes a report.
GRANT SELECT, INSERT, UPDATE ON reports TO stockroom_app;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON reports FROM stockroom_app;

-- TRUNCATE ignores row-level security, so take it from PUBLIC and the owner too.
REVOKE TRUNCATE ON reports FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format('REVOKE TRUNCATE ON reports FROM %I', current_user);
END
$$;
