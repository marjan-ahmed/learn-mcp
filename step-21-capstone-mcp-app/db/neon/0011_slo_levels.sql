-- 0011: the two higher levels AKU-EB's syllabus uses, analyse and evaluate.
ALTER TABLE slos DROP CONSTRAINT slos_level_check;
ALTER TABLE slos ADD CONSTRAINT slos_level_check
  CHECK (level IN ('remember', 'understand', 'apply', 'analyse', 'evaluate'));
