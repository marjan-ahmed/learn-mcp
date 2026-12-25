-- 0018: the event outbox (step 15, the transactional outbox pattern).
--
-- An event is written HERE, in the same transaction as the change that caused
-- it (saveOrder, src/sales/create-order.ts). So:
--   - the order commits  -> its event row commits with it, and can't be lost
--                           even if the queue send after the commit fails
--                           (the scheduled relay finds rows still unpublished);
--   - the order rolls back -> the event row rolls back too: no event for an
--                           order that doesn't exist.
-- The queue consumer reads the row back and delivers it (src/events/consumer.ts).
-- The same rows answer events/poll and list_recent_events, so every delivery
-- mode sees the same events with the same IDs.
--
-- seq          a global, increasing number: the poll cursor ("everything after
--              seq N"). Gaps are normal (other companies' rows, rolled-back
--              inserts); only the order matters.
-- event_id     the stable ID every delivery carries, so a client can drop a copy.
-- dedupe_key   why the row exists, unique per company, so the SAME change can't
--              make two events: 'order:<order_id>', or
--              'threshold:<YYYY-MM>:<threshold>' (once per month per value).
-- user_id,     the step 7 tenant envelope of the request that caused the event
-- request_id   (with org_id). For logs and the run-time authority checks; never
--              sent to a client.
-- published_at set when the queue consumer has handed the event to its
--              subscribers. NULL rows older than a minute are re-sent by the relay.
--
-- Same protection as every business table: org_id on every row, row-level
-- security forced on, one tenant_isolation policy.

CREATE TABLE IF NOT EXISTS event_outbox (
  seq          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id       text        NOT NULL,
  event_id     uuid        NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  name         text        NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  dedupe_key   text        NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 200),
  payload      jsonb       NOT NULL,
  user_id      text        NOT NULL,
  request_id   text        NOT NULL,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  UNIQUE (org_id, dedupe_key)
);

-- Polling and list_recent_events read one company's rows in seq order.
CREATE INDEX IF NOT EXISTS event_outbox_org_seq ON event_outbox (org_id, seq);
-- The relay looks only for rows not yet published.
CREATE INDEX IF NOT EXISTS event_outbox_unpublished ON event_outbox (org_id, occurred_at) WHERE published_at IS NULL;

ALTER TABLE event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_outbox FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON event_outbox;
CREATE POLICY tenant_isolation ON event_outbox
  AS PERMISSIVE
  FOR ALL
  TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- saveOrder inserts; the consumer marks published_at; the relay deletes rows
-- older than the retention window (7 days). Nothing else may change a row:
-- an event, once written, says what happened.
GRANT SELECT, INSERT, DELETE ON event_outbox TO stockroom_app;
GRANT UPDATE (published_at) ON event_outbox TO stockroom_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON event_outbox FROM stockroom_app;

-- TRUNCATE ignores row-level security, so take it from PUBLIC and the owner too.
REVOKE TRUNCATE ON event_outbox FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format('REVOKE TRUNCATE ON event_outbox FROM %I', current_user);
END
$$;
