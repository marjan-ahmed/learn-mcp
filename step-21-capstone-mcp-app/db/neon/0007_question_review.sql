-- 0007: a person approves a question before a mock paper may use it.
--
-- Every question starts as proposed. Changing its wording, options or mark
-- points sends it back to proposed, so an approval always covers what is shown.

ALTER TABLE questions
  ADD COLUMN status     text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected')),
  ADD COLUMN decided_by text,
  ADD COLUMN decided_at timestamptz,
  ADD CONSTRAINT decision_has_a_name CHECK ((status = 'proposed') = (decided_at IS NULL AND decided_by IS NULL));

CREATE FUNCTION reopen_question() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE questions SET status = 'proposed', decided_by = NULL, decided_at = NULL
   WHERE question_id IN (OLD.question_id, NEW.question_id) AND status <> 'proposed';
  RETURN NULL;
END
$$;
CREATE TRIGGER question_changed AFTER UPDATE ON questions
  FOR EACH ROW WHEN ((OLD.type, OLD.marks, OLD.stem, OLD.slo_id) IS DISTINCT FROM (NEW.type, NEW.marks, NEW.stem, NEW.slo_id))
  EXECUTE FUNCTION reopen_question();
CREATE TRIGGER question_options_changed AFTER INSERT OR UPDATE OR DELETE ON question_options
  FOR EACH ROW EXECUTE FUNCTION reopen_question();
CREATE TRIGGER question_parts_changed AFTER INSERT OR UPDATE OR DELETE ON question_parts
  FOR EACH ROW EXECUTE FUNCTION reopen_question();
CREATE TRIGGER question_points_changed AFTER INSERT OR UPDATE OR DELETE ON mark_points
  FOR EACH ROW EXECUTE FUNCTION reopen_question();
