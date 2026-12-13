-- 0020: the audit log (step 16, SECURITY.md R9).
--
-- One row per tool call, and one per consequential action of a job with no
-- person behind it (service:outbox-relay). It answers "who did what, when,
-- and did it work?" after an incident, without holding anything an attacker
-- would want:
--
-- actor        the user ID from the verified token, or a service identity
--              ('service:outbox-relay'). Never an email or a name.
-- actor_type   'user' or 'service'.
-- tool         the tool name, or the job's action ('cron:outbox-relay').
-- outcome      ok | input_required | refused | error.
-- code         a short reason for anything but ok ('rate_limited',
--              'forbidden', 'confirmation', 'db_unavailable', 'tool_error',
--              'exception').
-- arg_keys     the NAMES of the arguments sent, never their values: no
--              emails, CSV text, confirmation words, tokens or webhook URLs.
-- request_id   ties the row to the Worker's log lines for the same request.
-- duration_ms  how long the call took.
--
-- Same protection as every business table: org_id on every row, row-level
-- security forced on, one tenant_isolation policy. Append-only for the app:
-- it can INSERT and SELECT, never UPDATE or DELETE, so a compromised request
-- can't erase its own trail. Old rows are removed by the owner, by hand.

CREATE TABLE IF NOT EXISTS audit_log (
  id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      text        NOT NULL,
  actor       text        NOT NULL CHECK (length(actor) BETWEEN 1 AND 200),
  actor_type  text        NOT NULL CHECK (actor_type IN ('user', 'service')),
  tool        text        NOT NULL CHECK (length(tool) BETWEEN 1 AND 100),
  outcome     text        NOT NULL CHECK (outcome IN ('ok', 'input_required', 'refused', 'error')),
  code        text        CHECK (code IS NULL OR length(code) <= 40),
  arg_keys    text[]      NOT NULL DEFAULT '{}' CHECK (cardinality(arg_keys) <= 50),
  request_id  text        NOT NULL CHECK (length(request_id) <= 200),
  duration_ms integer     NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  at          timestamptz NOT NULL DEFAULT now()
);

-- An admin reads one company's newest rows first.
CREATE INDEX IF NOT EXISTS audit_log_org_at ON audit_log (org_id, at DESC);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON audit_log;
CREATE POLICY tenant_isolation ON audit_log
  AS PERMISSIVE
  FOR ALL
  TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Append-only for the connector role.
GRANT SELECT, INSERT ON audit_log TO stockroom_app;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON audit_log FROM stockroom_app;

-- TRUNCATE ignores row-level security, so take it from PUBLIC and the owner too.
REVOKE TRUNCATE ON audit_log FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format('REVOKE TRUNCATE ON audit_log FROM %I', current_user);
END
$$;
