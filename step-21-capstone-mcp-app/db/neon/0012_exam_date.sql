-- The day of the student's exam, if they told us. The today tool counts down to
-- it and sizes the revision weeks by it. Null until they give one.
ALTER TABLE study_profiles ADD COLUMN exam_date date;
