-- What a student told us when they connected: their class and the subjects they
-- want to study. One row per person, theirs alone.
CREATE TABLE study_profiles (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  user_id     text        NOT NULL CHECK (user_id <> ''),
  -- 9 and 10 are SSC-I and SSC-II, 11 and 12 are HSSC-I and HSSC-II.
  grade       smallint    NOT NULL CHECK (grade BETWEEN 9 AND 12),
  subjects    text[]      NOT NULL CHECK (cardinality(subjects) BETWEEN 1 AND 20),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
ALTER TABLE study_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE study_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY own_profile ON study_profiles FOR ALL TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON study_profiles TO slate_app;
