-- A written answer is marked in two calls (src/tools/check-answer.ts). Between
-- them we keep a hash of the answer, never the answer, so the second call can't
-- swap in a better one after seeing the mark points. The row goes once marked.
CREATE TABLE marking_checks (
  org_id       text        NOT NULL CHECK (org_id <> ''),
  user_id      text        NOT NULL CHECK (user_id <> ''),
  question_id  int         NOT NULL REFERENCES questions ON DELETE CASCADE,
  answer_hash  text        NOT NULL CHECK (length(answer_hash) = 64),
  expires_at   timestamptz NOT NULL,
  PRIMARY KEY (org_id, user_id, question_id)
);
ALTER TABLE marking_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE marking_checks FORCE ROW LEVEL SECURITY;
CREATE POLICY own_checks ON marking_checks FOR ALL TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON marking_checks TO slate_app;
