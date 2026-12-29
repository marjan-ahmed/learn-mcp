-- The drawing on a student's SLO card. The chat's assistant sends it with
-- draw_for_slo and the card fetches it, because a card can't be sent anything
-- after it opens. Kept for a week, so an old chat shows the same picture and
-- doesn't draw a new one. One per person and SLO, theirs alone.
CREATE TABLE slo_drawings (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  user_id     text        NOT NULL CHECK (user_id <> ''),
  subject     text        NOT NULL,
  level       text        NOT NULL,
  slo         text        NOT NULL,
  -- slate is the small drawing the card makes when the assistant sends none.
  made_by     text        NOT NULL CHECK (made_by IN ('assistant', 'slate')),
  visual      jsonb       NOT NULL CHECK (octet_length(visual::text) <= 100000),
  drawn_at    timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL DEFAULT now() + interval '7 days',
  PRIMARY KEY (org_id, user_id, subject, level, slo)
);
ALTER TABLE slo_drawings ENABLE ROW LEVEL SECURITY;
ALTER TABLE slo_drawings FORCE ROW LEVEL SECURITY;
CREATE POLICY own_drawings ON slo_drawings FOR ALL TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON slo_drawings TO slate_app;
