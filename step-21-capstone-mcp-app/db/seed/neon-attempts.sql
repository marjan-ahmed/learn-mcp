-- A few practice marks for two of the made-up students (db/seed/d1-students.sql),
-- so progress and the revision plan have something to show in development.
INSERT INTO attempts (org_id, user_id, question_id, marks_awarded)
SELECT s.org_id, s.user_id, q.question_id, CASE WHEN q.question_id % 3 = 0 THEN 0 ELSE q.marks END
  FROM (VALUES ('org_user_seed_1', 'user_seed_1', 'mcq'), ('org_user_seed_2', 'user_seed_2', 'crq')) AS s (org_id, user_id, type)
  JOIN questions q ON q.type = s.type
  JOIN slos o ON o.slo_id = q.slo_id AND o.code LIKE '11.%'
 WHERE NOT EXISTS (SELECT 1 FROM attempts a WHERE a.org_id = s.org_id AND a.question_id = q.question_id);
