-- 0004: what the map build and the review screen need, and packets made of the
-- approved passages instead of points written by hand.

-- A source belongs to a subject; subject.json says which grades use it.
CREATE TABLE source_grades (
  source_id int      NOT NULL REFERENCES sources ON DELETE CASCADE,
  grade     smallint NOT NULL CHECK (grade BETWEEN 9 AND 12),
  PRIMARY KEY (source_id, grade)
);

ALTER TABLE slo_sources
  ADD COLUMN note       text,
  ADD COLUMN decided_by text,
  ADD COLUMN decided_at timestamptz,
  ADD CONSTRAINT decision_has_a_name CHECK ((status = 'proposed') = (decided_at IS NULL AND decided_by IS NULL));

-- Every passage the model judged is kept, the 'none' ones too, so a reviewer
-- can see them and turn one on.
ALTER TABLE slo_source_passages
  ADD COLUMN coverage text NOT NULL CHECK (coverage IN ('full', 'partial', 'none')),
  ADD COLUMN reason   text NOT NULL,
  ADD COLUMN score    real NOT NULL;   -- its place in the search, higher is better

CREATE OR REPLACE VIEW slo_source_pages AS
  SELECT s.slo_id, s.source_id, min(p.page_from) AS page_from, max(p.page_to) AS page_to
    FROM slo_source_passages s JOIN passages p USING (passage_id, source_id)
   WHERE s.coverage <> 'none'
   GROUP BY s.slo_id, s.source_id;

-- What a reviewer found wrong in a book, or two books that disagree.
CREATE TABLE book_flags (
  flag_id         int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slo_id          int  NOT NULL REFERENCES slos ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('book_error', 'conflict')),
  source_id       int  NOT NULL REFERENCES sources ON DELETE CASCADE,
  other_source_id int  REFERENCES sources ON DELETE CASCADE,
  note            text NOT NULL CHECK (length(note) BETWEEN 1 AND 2000),
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  resolved_at     timestamptz,
  CHECK ((kind = 'conflict') = (other_source_id IS NOT NULL)),
  CHECK (other_source_id <> source_id)
);

-- The packet explain_slo will read: one row, built from approved rows only.
-- These three tables held the earlier design and were never filled.
DROP TABLE point_citations;
DROP TABLE packet_points;
DROP TABLE slo_packets;
CREATE TABLE slo_packets (
  slo_id   int  PRIMARY KEY REFERENCES slos ON DELETE CASCADE,
  coverage text NOT NULL CHECK (coverage IN ('full', 'partial', 'not_covered')),
  body     jsonb NOT NULL,
  tokens   int  NOT NULL CHECK (tokens >= 0),
  built_at timestamptz NOT NULL DEFAULT now()
);

-- A packet never outlives what it was built from: any change to the mapping,
-- the SLO or a cited passage removes it, and the next build makes a new one.
CREATE FUNCTION drop_slo_packet() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM slo_packets WHERE slo_id IN (OLD.slo_id, NEW.slo_id);
  RETURN NULL;
END
$$;
CREATE TRIGGER mapping_changed AFTER INSERT OR UPDATE OR DELETE ON slo_sources
  FOR EACH ROW EXECUTE FUNCTION drop_slo_packet();
CREATE TRIGGER mapped_passage_changed AFTER INSERT OR UPDATE OR DELETE ON slo_source_passages
  FOR EACH ROW EXECUTE FUNCTION drop_slo_packet();
CREATE TRIGGER slo_changed AFTER UPDATE ON slos
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION drop_slo_packet();

-- If a passage disappears (the book was split again), the approval no longer
-- describes what was seen: it goes back to proposed.
CREATE FUNCTION reopen_slo_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE slo_sources SET status = 'proposed', decided_by = NULL, decided_at = NULL
   WHERE slo_id = OLD.slo_id AND source_id = OLD.source_id AND status <> 'proposed';
  RETURN NULL;
END
$$;
CREATE TRIGGER mapped_passage_removed AFTER DELETE ON slo_source_passages
  FOR EACH ROW EXECUTE FUNCTION reopen_slo_source();

GRANT SELECT ON source_grades, slo_packets, book_flags TO slate_app;
