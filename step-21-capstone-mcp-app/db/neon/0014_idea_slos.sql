-- 0014: which SLOs an exam idea belongs to.
--
-- The assistant writes its questions as they are asked for, so an idea has to be
-- found from the SLO itself, not through a stored question.
CREATE TABLE exam_idea_slos (
  idea_id int NOT NULL REFERENCES exam_ideas ON DELETE CASCADE,
  slo_id  int NOT NULL REFERENCES slos ON DELETE CASCADE,
  PRIMARY KEY (idea_id, slo_id)
);
CREATE INDEX exam_idea_slos_slo ON exam_idea_slos (slo_id);
GRANT SELECT ON exam_idea_slos TO slate_app;
