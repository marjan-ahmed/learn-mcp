-- 0018: when Slate may mention its price, and how many people pay.
--
-- No new personal data. my_study_so_far() reads rows that are already kept, and
-- page_counts holds a day and a number: no person, browser or address.

-- What this student has done, so a limit message can name it and never quotes a
-- price before one explanation and one finished short test. The Worker can't read
-- audit_log, so this runs as the owner and returns only the caller's own counts.
CREATE FUNCTION my_study_so_far() RETURNS TABLE (explained int, explained_today int, tested int, tested_today int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  org text := current_setting('app.tenant_id', true);
  me  text := current_setting('app.user_id', true);
  today timestamptz := date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi';
BEGIN
  IF coalesce(org, '') = '' OR coalesce(me, '') = '' THEN RAISE EXCEPTION 'no person in this transaction'; END IF;
  RETURN QUERY
    SELECT a.n, a.t, p.n, p.t
      FROM (SELECT count(*)::int AS n, (count(*) FILTER (WHERE at >= today))::int AS t
              FROM audit_log WHERE org_id = org AND user_id = me AND tool = 'explain_slo' AND outcome = 'ok') a,
           (SELECT count(*)::int AS n, (count(*) FILTER (WHERE finished_at >= today))::int AS t
              FROM practice_states WHERE org_id = org AND user_id = me AND tests_finished > 0) p;
END
$$;

-- Visits to a page of the website, one row a day.
CREATE TABLE page_counts (
  day   date   NOT NULL,
  page  text   NOT NULL CHECK (page IN ('plans')),
  views int    NOT NULL DEFAULT 1 CHECK (views > 0),
  PRIMARY KEY (day, page)
);
-- No policy: the Worker can only add one through the function below.
ALTER TABLE page_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_counts FORCE ROW LEVEL SECURITY;

-- Anyone can call this through the website, so a day stops at 100,000.
CREATE FUNCTION count_plans_view() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO page_counts (day, page) VALUES ((now() AT TIME ZONE 'Asia/Karachi')::date, 'plans')
  ON CONFLICT (day, page) DO UPDATE SET views = page_counts.views + 1 WHERE page_counts.views < 100000
$$;

REVOKE ALL ON FUNCTION my_study_so_far, count_plans_view FROM PUBLIC;
GRANT EXECUTE ON FUNCTION my_study_so_far, count_plans_view TO slate_app;
