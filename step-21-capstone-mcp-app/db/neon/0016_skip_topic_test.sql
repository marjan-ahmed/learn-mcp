-- 0016: when a student last skipped the short test that comes after a topic.
--
-- The assistant offers that test as the next step. After a skip it stays quiet for
-- a week (src/profile.ts), so nobody is asked at the end of every topic.
ALTER TABLE study_profiles ADD COLUMN tests_skipped_at timestamptz;
