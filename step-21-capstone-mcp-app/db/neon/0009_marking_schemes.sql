-- 0009: full mark schemes, as the marking engine (src/marking/mark.ts) reads them.
--
-- A scheme is part of its question, so it is a draft until the question is
-- approved, and any change to it sends the question back to proposed (0007).

ALTER TABLE questions
  -- The question's own command word, when it differs from its SLO's.
  ADD COLUMN command_word text,
  -- The question's own compound, reactants or case: an answer that uses none of
  -- them answers another question. Any one is enough.
  ADD COLUMN own_terms    text[] NOT NULL DEFAULT '{}',
  -- What the loader last wrote, so an unchanged question keeps its approval.
  ADD COLUMN content_hash text;

DROP TRIGGER question_changed ON questions;
CREATE TRIGGER question_changed AFTER UPDATE ON questions
  FOR EACH ROW WHEN ((OLD.type, OLD.marks, OLD.stem, OLD.slo_id, OLD.command_word, OLD.own_terms)
    IS DISTINCT FROM (NEW.type, NEW.marks, NEW.stem, NEW.slo_id, NEW.command_word, NEW.own_terms))
  EXECUTE FUNCTION reopen_question();

-- "Any two of these four": the group says how many marks its points can earn.
CREATE TABLE mark_groups (
  question_id int      NOT NULL REFERENCES questions ON DELETE CASCADE,
  group_name  text     NOT NULL CHECK (group_name <> ''),
  any_n       smallint NOT NULL CHECK (any_n > 0),
  PRIMARY KEY (question_id, group_name)
);
CREATE TRIGGER question_groups_changed AFTER INSERT OR UPDATE OR DELETE ON mark_groups
  FOR EACH ROW EXECUTE FUNCTION reopen_question();

ALTER TABLE mark_points
  -- What sort of point it is. Each subject's rules in subject.json name kinds.
  ADD COLUMN kind         text   NOT NULL DEFAULT 'point' CHECK (kind ~ '^[a-z][a-z_]*$'),
  ADD COLUMN accept       text[] NOT NULL DEFAULT '{}',
  ADD COLUMN reject       text[] NOT NULL DEFAULT '{}',
  -- Words the answer must use for this point; "a|b" means either.
  ADD COLUMN needs        text[] NOT NULL DEFAULT '{}',
  ADD COLUMN group_name   text,
  -- The position of the earlier point whose result this one builds on.
  ADD COLUMN carries_from smallint,
  ADD FOREIGN KEY (question_id, group_name) REFERENCES mark_groups ON DELETE CASCADE;

-- Where the books say it. The model answer uses only points cited to a passage
-- that is still approved for the question's SLO.
CREATE TABLE mark_point_citations (
  mark_point_id int NOT NULL REFERENCES mark_points ON DELETE CASCADE,
  passage_id    int NOT NULL REFERENCES passages ON DELETE CASCADE,
  PRIMARY KEY (mark_point_id, passage_id)
);

GRANT SELECT ON mark_groups, mark_point_citations TO slate_app;
