-- 0003: the content tables, in third normal form, and attempts rebuilt on them.
--
-- Two kinds of table:
--   content  the same for every student. No user_id. The Worker may only read it;
--            scripts/ingest writes it as the owner.
--   theirs   attempts. Forced row-level security on the org AND the user_id.
--
-- Nothing here names a subject: any AKU-EB syllabus is rows.

CREATE EXTENSION IF NOT EXISTS vector;

-- attempts from 0002 described the question in its own columns. It now points at
-- a question, and level, subject, topic, type and total marks follow from that.
-- Nothing has been deployed, so no real row is lost.
DROP TABLE attempts;

CREATE TABLE levels (
  level_code text PRIMARY KEY CHECK (level_code IN ('ssc', 'hssc')),
  name       text NOT NULL
);
INSERT INTO levels VALUES ('ssc', 'Secondary School Certificate'), ('hssc', 'Higher Secondary School Certificate');

CREATE TABLE subjects (
  subject_id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  level_code text  NOT NULL REFERENCES levels,
  slug       text  NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{0,39}$'),
  name       text  NOT NULL,
  -- content/<level>/<subject>/subject.json, as loaded.
  config     jsonb NOT NULL,
  UNIQUE (level_code, slug)
);

CREATE TABLE topics (
  topic_id   int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subject_id int      NOT NULL REFERENCES subjects ON DELETE CASCADE,
  grade      smallint NOT NULL CHECK (grade BETWEEN 9 AND 12),
  number     smallint NOT NULL CHECK (number > 0),
  title      text     NOT NULL,
  UNIQUE (subject_id, grade, number)
);

CREATE TABLE subtopics (
  subtopic_id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  topic_id    int      NOT NULL REFERENCES topics ON DELETE CASCADE,
  number      smallint NOT NULL CHECK (number > 0),
  title       text     NOT NULL,
  UNIQUE (topic_id, number)
);

-- An SLO's grade and topic follow from its subtopic, so they are not repeated.
CREATE TABLE slos (
  slo_id       int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subtopic_id  int  NOT NULL REFERENCES subtopics ON DELETE CASCADE,
  code         text NOT NULL CHECK (length(code) BETWEEN 1 AND 20),
  text         text NOT NULL,   -- our wording, never the syllabus's
  command_word text NOT NULL,
  level        text NOT NULL CHECK (level IN ('remember', 'understand', 'apply')),
  depth_note   text,
  examined     boolean NOT NULL DEFAULT true,
  UNIQUE (subtopic_id, code)
);

-- Old syllabus codes, because past e-marking notes use them. One old SLO can
-- become several new ones and the other way round.
CREATE TABLE slo_code_map (
  old_syllabus text NOT NULL,
  old_code     text NOT NULL CHECK (length(old_code) BETWEEN 1 AND 20),
  slo_id       int  NOT NULL REFERENCES slos ON DELETE CASCADE,
  similarity   real NOT NULL CHECK (similarity BETWEEN -1 AND 1),
  status       text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected')),
  decided_by   text,
  decided_at   timestamptz,
  PRIMARY KEY (old_syllabus, old_code, slo_id),
  CHECK ((status = 'proposed') = (decided_at IS NULL))
);

CREATE TABLE sources (
  source_id  int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subject_id int      NOT NULL REFERENCES subjects ON DELETE CASCADE,
  slug       text     NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{0,39}$'),
  title      text     NOT NULL,
  publisher  text     NOT NULL,
  edition    text,
  kind       text     NOT NULL CHECK (kind IN ('book', 'website')),
  aku_rank   smallint NOT NULL CHECK (aku_rank BETWEEN 1 AND 3),
  r2_key     text,     -- the PDF in the private bucket
  UNIQUE (subject_id, slug)
);

CREATE TABLE passages (
  passage_id      int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id       int  NOT NULL REFERENCES sources ON DELETE CASCADE,
  ordinal         int  NOT NULL CHECK (ordinal > 0),
  chapter         text NOT NULL,
  section         text NOT NULL,
  page_from       smallint NOT NULL CHECK (page_from > 0),
  page_to         smallint NOT NULL,
  text            text NOT NULL,
  tokens          int  NOT NULL CHECK (tokens > 0),
  embedding       vector(1024) NOT NULL,
  embedding_model text NOT NULL,
  keywords        tsvector GENERATED ALWAYS AS (to_tsvector('english', section || ' ' || text)) STORED,
  UNIQUE (source_id, ordinal),
  CHECK (page_to >= page_from)
);
CREATE INDEX passages_keywords ON passages USING gin (keywords);
CREATE INDEX passages_embedding ON passages USING hnsw (embedding vector_cosine_ops);

-- Which source covers which SLO. Decided offline and approved by a person.
CREATE TABLE slo_sources (
  slo_id    int      NOT NULL REFERENCES slos ON DELETE CASCADE,
  source_id int      NOT NULL REFERENCES sources ON DELETE CASCADE,
  coverage  text     NOT NULL CHECK (coverage IN ('full', 'partial', 'none')),
  rank      smallint NOT NULL CHECK (rank > 0),   -- order of use for this SLO
  status    text     NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected')),
  PRIMARY KEY (slo_id, source_id)
);
-- The passages behind a row, one per line. Their pages are read from them
-- (slo_source_pages), never typed twice.
CREATE TABLE slo_source_passages (
  slo_id     int NOT NULL,
  source_id  int NOT NULL,
  passage_id int NOT NULL REFERENCES passages ON DELETE CASCADE,
  PRIMARY KEY (slo_id, source_id, passage_id),
  FOREIGN KEY (slo_id, source_id) REFERENCES slo_sources ON DELETE CASCADE
);
CREATE VIEW slo_source_pages AS
  SELECT s.slo_id, s.source_id, min(p.page_from) AS page_from, max(p.page_to) AS page_to
    FROM slo_source_passages s JOIN passages p USING (passage_id, source_id)
   GROUP BY s.slo_id, s.source_id;

CREATE TABLE slo_packets (
  slo_id       int  PRIMARY KEY REFERENCES slos ON DELETE CASCADE,
  coverage     text NOT NULL CHECK (coverage IN ('covered', 'not_covered')),
  concept      text,
  leave_out    text,
  content_hash text NOT NULL,
  approved_by  text NOT NULL,
  approved_at  timestamptz NOT NULL
);
CREATE TABLE packet_points (
  slo_id   int      NOT NULL REFERENCES slo_packets ON DELETE CASCADE,
  position smallint NOT NULL CHECK (position > 0),
  text     text     NOT NULL,
  PRIMARY KEY (slo_id, position)
);
CREATE TABLE point_citations (
  slo_id     int      NOT NULL,
  position   smallint NOT NULL,
  passage_id int      NOT NULL REFERENCES passages,
  PRIMARY KEY (slo_id, position, passage_id),
  FOREIGN KEY (slo_id, position) REFERENCES packet_points ON DELETE CASCADE
);

CREATE TABLE questions (
  question_id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slo_id      int      NOT NULL REFERENCES slos ON DELETE CASCADE,
  type        text     NOT NULL CHECK (type IN ('mcq', 'crq', 'erq')),
  marks       smallint NOT NULL CHECK (marks > 0),
  stem        text     NOT NULL,
  CHECK (type <> 'mcq' OR marks = 1)
);
CREATE TABLE question_parts (
  question_id  int      NOT NULL REFERENCES questions ON DELETE CASCADE,
  part         text     NOT NULL CHECK (part ~ '^[a-z]$'),
  marks        smallint NOT NULL CHECK (marks > 0),
  command_word text     NOT NULL,
  text         text     NOT NULL,
  PRIMARY KEY (question_id, part)
);
CREATE TABLE question_options (
  question_id int     NOT NULL REFERENCES questions ON DELETE CASCADE,
  label       text    NOT NULL CHECK (label IN ('A', 'B', 'C', 'D')),
  text        text    NOT NULL,
  is_key      boolean NOT NULL,
  why_wrong   text,
  PRIMARY KEY (question_id, label)
);
CREATE UNIQUE INDEX question_one_key ON question_options (question_id) WHERE is_key;

-- An MCQ has four options and one key; other types have none. Checked at COMMIT,
-- so a question and its options can be inserted in one transaction.
CREATE FUNCTION check_question_options() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  qid int := coalesce(NEW.question_id, OLD.question_id);
BEGIN
  IF EXISTS (
    SELECT 1 FROM questions q
      LEFT JOIN question_options o USING (question_id)
     WHERE q.question_id = qid
     GROUP BY q.question_id, q.type
    HAVING (q.type = 'mcq' AND (count(o.label) <> 4 OR count(*) FILTER (WHERE o.is_key) <> 1))
        OR (q.type <> 'mcq' AND count(o.label) <> 0)
  ) THEN
    RAISE EXCEPTION 'question %: an MCQ needs four options and one key, other types none', qid USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER question_has_options AFTER INSERT OR UPDATE ON questions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_question_options();
CREATE CONSTRAINT TRIGGER options_are_complete AFTER INSERT OR UPDATE OR DELETE ON question_options
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_question_options();

CREATE TABLE mark_points (
  mark_point_id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  question_id   int      NOT NULL REFERENCES questions ON DELETE CASCADE,
  part          text,
  position      smallint NOT NULL CHECK (position > 0),
  marks         smallint NOT NULL DEFAULT 1 CHECK (marks > 0),
  text          text     NOT NULL,
  UNIQUE NULLS NOT DISTINCT (question_id, part, position),
  FOREIGN KEY (question_id, part) REFERENCES question_parts ON DELETE CASCADE
);

-- The model paper's shape: papers, their questions, and what each may be on.
CREATE TABLE paper_blueprints (
  blueprint_id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subject_id   int      NOT NULL REFERENCES subjects ON DELETE CASCADE,
  grade        smallint NOT NULL CHECK (grade BETWEEN 9 AND 12),
  paper        smallint NOT NULL CHECK (paper > 0),
  edition      text     NOT NULL,
  minutes      smallint NOT NULL CHECK (minutes > 0),
  marks        smallint NOT NULL CHECK (marks > 0),
  UNIQUE (subject_id, grade, paper)
);
CREATE TABLE blueprint_sections (
  section_id     int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  blueprint_id   int      NOT NULL REFERENCES paper_blueprints ON DELETE CASCADE,
  position       smallint NOT NULL CHECK (position > 0),
  type           text     NOT NULL CHECK (type IN ('mcq', 'crq', 'erq')),
  question_count smallint NOT NULL CHECK (question_count > 0),
  marks_each     smallint NOT NULL CHECK (marks_each > 0),
  UNIQUE (blueprint_id, position)
);
-- The topics a section draws on. Two or more choice numbers mean either/or.
CREATE TABLE blueprint_section_topics (
  section_id int      NOT NULL REFERENCES blueprint_sections ON DELETE CASCADE,
  topic_id   int      NOT NULL REFERENCES topics ON DELETE CASCADE,
  choice     smallint NOT NULL DEFAULT 1 CHECK (choice > 0),
  PRIMARY KEY (section_id, topic_id)
);

CREATE TABLE pacing (
  subtopic_id   int      NOT NULL REFERENCES subtopics ON DELETE CASCADE,
  guide_edition text     NOT NULL,
  periods       smallint NOT NULL CHECK (periods > 0),
  PRIMARY KEY (subtopic_id, guide_edition)
);

GRANT SELECT ON levels, subjects, topics, subtopics, slos, slo_code_map, sources, passages,
  slo_sources, slo_source_passages, slo_source_pages, slo_packets, packet_points, point_citations,
  questions, question_parts, question_options, mark_points, paper_blueprints, blueprint_sections,
  blueprint_section_topics, pacing TO slate_app;

-- One row per marked answer: which question and how many marks, never the answer
-- and never a name.
CREATE TABLE attempts (
  org_id        text        NOT NULL CHECK (org_id <> ''),
  attempt_id    uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id       text        NOT NULL CHECK (user_id <> ''),
  question_id   int         NOT NULL REFERENCES questions,
  marks_awarded smallint    NOT NULL CHECK (marks_awarded >= 0),
  attempted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, attempt_id)
);
CREATE INDEX attempts_by_person ON attempts (org_id, user_id, question_id);
ALTER TABLE attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY own_attempts ON attempts FOR ALL TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true));
-- Marks are never changed. DELETE is for delete_my_data.
GRANT SELECT, INSERT, DELETE ON attempts TO slate_app;

-- Progress is worked out, never stored, so it can't disagree with the attempts.
-- security_invoker makes the policy on attempts apply to whoever reads the view.
CREATE VIEW progress WITH (security_invoker = true) AS
  SELECT a.org_id, a.user_id, su.level_code, t.grade, su.slug AS subject, t.number AS topic, s.slo_id, s.code AS slo,
         count(*)::int AS attempts, sum(a.marks_awarded)::int AS marks_awarded, sum(q.marks)::int AS marks_total,
         max(a.attempted_at) AS last_attempt
    FROM attempts a
    JOIN questions q USING (question_id)
    JOIN slos s USING (slo_id)
    JOIN subtopics st USING (subtopic_id)
    JOIN topics t USING (topic_id)
    JOIN subjects su USING (subject_id)
   GROUP BY a.org_id, a.user_id, su.level_code, t.grade, su.slug, t.number, s.slo_id, s.code;
GRANT SELECT ON progress TO slate_app;
