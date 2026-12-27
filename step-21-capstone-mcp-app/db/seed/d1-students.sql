-- Three made-up students for local development, each with a study space of
-- their own. They can't sign in (there is no Google account behind them).
INSERT OR IGNORE INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES
  ('user_seed_1', 'Ayesha Sample', 'ayesha@students.example', 1, '2026-12-25T00:00:00.000Z', '2026-12-25T00:00:00.000Z'),
  ('user_seed_2', 'Bilal Sample', 'bilal@students.example', 1, '2026-12-25T00:00:00.000Z', '2026-12-25T00:00:00.000Z'),
  ('user_seed_3', 'Hina Sample', 'hina@students.example', 1, '2026-12-25T00:00:00.000Z', '2026-12-25T00:00:00.000Z');
INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES
  ('org_user_seed_1', 'My study space', 'org_user_seed_1', '2026-12-25T00:00:00.000Z'),
  ('org_user_seed_2', 'My study space', 'org_user_seed_2', '2026-12-25T00:00:00.000Z'),
  ('org_user_seed_3', 'My study space', 'org_user_seed_3', '2026-12-25T00:00:00.000Z');
INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES
  ('mem_seed_1', 'org_user_seed_1', 'user_seed_1', 'student', '2026-12-25T00:00:00.000Z'),
  ('mem_seed_2', 'org_user_seed_2', 'user_seed_2', 'student', '2026-12-25T00:00:00.000Z'),
  ('mem_seed_3', 'org_user_seed_3', 'user_seed_3', 'student', '2026-12-25T00:00:00.000Z');
