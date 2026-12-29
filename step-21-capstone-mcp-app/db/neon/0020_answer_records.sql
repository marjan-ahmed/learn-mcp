-- 0020: what a student wrote, so they can find their own mistakes later.
--
-- Until now Slate kept only marks. This keeps, for each answered question, the
-- question, the student's own words, the right answer and the marks, for 12
-- months. It is the student's own writing: the privacy page, SECURITY.md and
-- delete_my_data all cover it. source says where it came from: a stored
-- practice question marked by check_answer, or a test the assistant wrote.
CREATE TABLE answer_records (
  org_id         text        NOT NULL CHECK (org_id <> ''),
  user_id        text        NOT NULL CHECK (user_id <> ''),
  record_id      uuid        NOT NULL DEFAULT gen_random_uuid(),
  source         text        NOT NULL CHECK (source IN ('practice', 'test')),
  -- For a test: which test and which question, so a card that saves twice saves once.
  test_id        uuid,
  number         smallint    CHECK (number IS NULL OR number BETWEEN 1 AND 30),
  subject        text        NOT NULL CHECK (subject ~ '^[a-z][a-z0-9-]{0,39}$'),
  grade          smallint    NOT NULL CHECK (grade BETWEEN 9 AND 12),
  slo            text        NOT NULL CHECK (length(slo) BETWEEN 1 AND 20),
  question_type  text        NOT NULL CHECK (question_type IN ('mcq', 'crq', 'erq')),
  stem           text        NOT NULL CHECK (length(stem) BETWEEN 1 AND 1500),
  my_answer      text        NOT NULL CHECK (length(my_answer) <= 4000),
  right_answer   text        CHECK (right_answer IS NULL OR length(right_answer) <= 1500),
  feedback       text        CHECK (feedback IS NULL OR length(feedback) <= 1500),
  -- Null for a written answer in a test, which the assistant marks in the chat.
  marks_awarded  smallint    CHECK (marks_awarded IS NULL OR marks_awarded >= 0),
  marks_total    smallint    NOT NULL CHECK (marks_total > 0),
  recorded_at    timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL DEFAULT now() + interval '12 months',
  PRIMARY KEY (org_id, record_id),
  CHECK (marks_awarded IS NULL OR marks_awarded <= marks_total),
  CHECK ((test_id IS NULL) = (number IS NULL))
);
CREATE UNIQUE INDEX answer_records_one_per_question ON answer_records (org_id, user_id, test_id, number) WHERE test_id IS NOT NULL;
CREATE INDEX answer_records_by_person ON answer_records (org_id, user_id, recorded_at DESC);
ALTER TABLE answer_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE answer_records FORCE ROW LEVEL SECURITY;
CREATE POLICY own_answers ON answer_records FOR ALL TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true));
GRANT SELECT, INSERT, DELETE ON answer_records TO slate_app;
