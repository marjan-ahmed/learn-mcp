-- 0019: room for AKU-EB's own wording of each SLO.
--
-- slos.text is Slate's own short version, written when the syllabus was loaded.
-- AKU-EB's 2025 syllabus may not be copied without its written permission, so
-- official_text stays empty until that permission is recorded. When it is filled,
-- every tool shows it word for word and says so. No personal data.
ALTER TABLE slos ADD COLUMN official_text text CHECK (official_text IS NULL OR length(official_text) BETWEEN 1 AND 600);
