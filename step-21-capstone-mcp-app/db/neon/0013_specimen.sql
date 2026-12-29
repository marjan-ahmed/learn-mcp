-- 0013: specimen exams.
--
-- Two kinds of question sit side by side: Slate's own, and the board's, each
-- with its paper and number. An idea is what a question tests, such as "Kc and
-- its unit". Which papers asked it is a count of the past, never a forecast.

CREATE TABLE exam_ideas (
  idea_id  int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  topic_id int  NOT NULL REFERENCES topics ON DELETE CASCADE,
  slug     text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title    text NOT NULL,
  -- The mistake the board's wrong options are built on, in our own words.
  trap     text NOT NULL,
  UNIQUE (topic_id, slug)
);
CREATE TABLE exam_idea_papers (
  idea_id  int      NOT NULL REFERENCES exam_ideas ON DELETE CASCADE,
  year     smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  paper    smallint NOT NULL CHECK (paper > 0),
  question text     NOT NULL,
  PRIMARY KEY (idea_id, year, paper, question)
);

ALTER TABLE questions
  ADD COLUMN origin         text   NOT NULL DEFAULT 'slate' CHECK (origin IN ('slate', 'board')),
  ADD COLUMN idea_id        int    REFERENCES exam_ideas ON DELETE SET NULL,
  -- Where one of the board's questions is printed, and where it was set again.
  ADD COLUMN paper_year     smallint,
  ADD COLUMN paper_no       smallint,
  ADD COLUMN paper_question text,
  ADD COLUMN also_in        text[] NOT NULL DEFAULT '{}',
  -- The board's questions one of ours follows, as year-paper-question.
  ADD COLUMN modelled_on    text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT board_question_names_its_paper
    CHECK ((origin = 'board') = (paper_year IS NOT NULL AND paper_no IS NOT NULL AND paper_question IS NOT NULL));

-- The board's words belong to the board. The app sees none of its questions
-- until a person records here on what basis they may be shown.
CREATE TABLE board_permission (
  only_row boolean     PRIMARY KEY DEFAULT true CHECK (only_row),
  basis    text        NOT NULL CHECK (basis <> ''),
  added_by text        NOT NULL CHECK (added_by <> ''),
  added_at timestamptz NOT NULL DEFAULT now()
);
-- Restrictive: it holds on top of the plan's own policy (0010), so no tool can
-- serve one by forgetting to ask.
CREATE POLICY board_needs_permission ON questions AS RESTRICTIVE FOR SELECT TO slate_app
  USING (origin = 'slate' OR (SELECT EXISTS (SELECT 1 FROM board_permission)));

-- The options and parts hold the board's words too, so they follow their question.
ALTER TABLE question_options ENABLE ROW LEVEL SECURITY;
CREATE POLICY with_its_question ON question_options FOR SELECT TO slate_app
  USING (EXISTS (SELECT 1 FROM questions q WHERE q.question_id = question_options.question_id));
ALTER TABLE question_parts ENABLE ROW LEVEL SECURITY;
CREATE POLICY with_its_question ON question_parts FOR SELECT TO slate_app
  USING (EXISTS (SELECT 1 FROM questions q WHERE q.question_id = question_parts.question_id));

GRANT SELECT ON exam_ideas, exam_idea_papers, board_permission TO slate_app;
