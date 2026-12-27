-- 0002: the tables that belong to a person in an org, and who may see a row.
--
-- src/db/tenant.ts sets these for one transaction, from the verified token and
-- the member table, never from tool input:
--   app.tenant_id       the org
--   app.user_id         the person
--
-- A missing setting reads as NULL, which matches no row: a query that skipped
-- the tenant module sees nothing.

-- One row per marked answer. It holds which question and which marks, never
-- the answer itself, and a user ID, never a name.
CREATE TABLE attempts (
  org_id         text        NOT NULL CHECK (org_id <> ''),
  attempt_id     uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id        text        NOT NULL CHECK (user_id <> ''),
  -- Where it sits in any AKU-EB syllabus. Nothing here is about Chemistry.
  level          text        NOT NULL CHECK (level IN ('ssc', 'hssc')),
  grade          smallint    NOT NULL CHECK (grade BETWEEN 9 AND 12),
  subject        text        NOT NULL CHECK (subject ~ '^[a-z][a-z0-9-]{0,39}$'),
  topic          text        NOT NULL CHECK (length(topic) BETWEEN 1 AND 20),
  slo            text        NOT NULL CHECK (length(slo) BETWEEN 1 AND 20),
  question_type  text        NOT NULL CHECK (question_type IN ('mcq', 'crq', 'erq')),
  marks_awarded  smallint    NOT NULL CHECK (marks_awarded >= 0),
  marks_total    smallint    NOT NULL CHECK (marks_total > 0),
  attempted_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, attempt_id),
  CHECK (marks_awarded <= marks_total),
  CHECK ((level = 'ssc') = (grade <= 10))
);
CREATE INDEX attempts_by_person ON attempts (org_id, user_id, level, grade, subject, topic, slo);

ALTER TABLE attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE attempts FORCE ROW LEVEL SECURITY;

-- Everyone reads and writes their own attempts, in the org they connected with.
CREATE POLICY own_attempts ON attempts FOR ALL TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true));

-- Marks are never changed. DELETE is for delete_my_data.
GRANT SELECT, INSERT, DELETE ON attempts TO slate_app;

-- Calls per person per time window, for the rate limits (src/tools/rate-limit.ts).
CREATE TABLE usage_counters (
  org_id        text        NOT NULL,
  user_id       text        NOT NULL,
  kind          text        NOT NULL CHECK (length(kind) BETWEEN 1 AND 20),
  window_start  timestamptz NOT NULL,
  calls         integer     NOT NULL DEFAULT 1 CHECK (calls > 0),
  PRIMARY KEY (org_id, user_id, kind, window_start)
);
ALTER TABLE usage_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY own_counters ON usage_counters FOR ALL TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON usage_counters TO slate_app;

-- Confirmations a destructive tool asked for (src/confirm.ts): the short codes
-- given out, and the form answers already used, so each works once.
CREATE TABLE confirmations (
  org_id      text        NOT NULL,
  user_id     text        NOT NULL,
  code        text        NOT NULL CHECK (length(code) BETWEEN 8 AND 64),
  tool        text        NOT NULL,
  args        text        NOT NULL,
  expires_at  timestamptz NOT NULL,
  used        boolean     NOT NULL DEFAULT false,
  PRIMARY KEY (org_id, user_id, code)
);
ALTER TABLE confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY own_confirmations ON confirmations FOR ALL TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON confirmations TO slate_app;

-- One row per tool call: who, which tool, how it ended. Argument NAMES only,
-- never values. The Worker can add a row but can't read, change or delete one,
-- so a request can neither look through the log nor erase its own trail.
CREATE TABLE audit_log (
  id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      text        NOT NULL,
  user_id     text        NOT NULL,
  tool        text        NOT NULL CHECK (length(tool) BETWEEN 1 AND 100),
  outcome     text        NOT NULL CHECK (outcome IN ('ok', 'input_required', 'refused', 'error')),
  code        text        CHECK (length(code) <= 40),
  arg_keys    text[]      NOT NULL DEFAULT '{}' CHECK (cardinality(arg_keys) <= 50),
  request_id  text        NOT NULL CHECK (length(request_id) <= 200),
  duration_ms integer     NOT NULL CHECK (duration_ms >= 0),
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_by_org ON audit_log (org_id, at DESC);
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY own_audit ON audit_log FOR ALL TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true));
GRANT INSERT ON audit_log TO slate_app;
