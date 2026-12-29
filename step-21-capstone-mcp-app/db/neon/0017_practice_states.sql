-- 0017: how a student is doing on an SLO in the tests their assistant writes.
--
-- Nobody has checked those questions, so their results are kept here and never in
-- attempts, which is where marks and progress come from. One row per person and SLO.
CREATE TABLE practice_states (
  org_id       text        NOT NULL CHECK (org_id <> ''),
  user_id      text        NOT NULL CHECK (user_id <> ''),
  slo_id       int         NOT NULL REFERENCES slos ON DELETE CASCADE,
  state        text        NOT NULL CHECK (state IN ('learning', 'passed', 'weak')),
  -- Weak results since the last good one. Two move the SLO up in the plan.
  weak_results smallint    NOT NULL DEFAULT 0 CHECK (weak_results >= 0),
  -- How many short tests that covered this SLO the student has finished.
  tests_finished int       NOT NULL DEFAULT 1 CHECK (tests_finished >= 1),
  -- The test counted last, so a card that sends its result twice counts once.
  last_test    uuid        NOT NULL,
  finished_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id, slo_id)
);
CREATE INDEX practice_states_slo ON practice_states (slo_id);
ALTER TABLE practice_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE practice_states FORCE ROW LEVEL SECURITY;
CREATE POLICY own_practice ON practice_states FOR ALL TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON practice_states TO slate_app;
