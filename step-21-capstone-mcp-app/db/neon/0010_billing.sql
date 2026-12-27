-- 0010: plans, 30-day passes, payments and tutor seats.
--
-- A plan belongs to an org, which here is one student. A paid month is a pass
-- with an end date, not a subscription, so nothing renews and nothing has to be
-- cancelled. The current plan is worked out from the passes, never stored.
--
-- A price or limit changes in a new migration: no code and no deploy.

CREATE TABLE plans (
  plan          text     PRIMARY KEY CHECK (plan IN ('free', 'monthly', 'tutor_seats')),
  name          text     NOT NULL,
  price_paisa   int      NOT NULL CHECK (price_paisa >= 0),   -- Safepay counts in paisa
  days          smallint CHECK (days > 0),
  calls_per_day int      NOT NULL CHECK (calls_per_day > 0),
  all_chapters  boolean  NOT NULL,
  CHECK ((price_paisa = 0) = (days IS NULL))
);
INSERT INTO plans VALUES
  ('free',        'Free',       0,     NULL, 20,  false),
  ('monthly',     'Monthly',    49900, 30,   100, true),
  -- The price of one seat, and what the student who uses it gets.
  ('tutor_seats', 'Tutor seat', 49900, 30,   100, true);

-- The first chapter of a subject is free. Topic 11 is the first one loaded for
-- Chemistry. scripts/ingest reads the same flag from subject.json.
ALTER TABLE topics ADD COLUMN free boolean NOT NULL DEFAULT false;
UPDATE topics t SET free = true FROM subjects s
 WHERE s.subject_id = t.subject_id AND s.level_code = 'ssc' AND s.slug = 'chemistry' AND t.grade = 10 AND t.number = 11;

-- What someone asked to buy. The price is fixed here, by the server.
CREATE TABLE checkouts (
  checkout_id  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),   -- also the secret part of the payment link
  org_id       text        NOT NULL CHECK (org_id <> ''),
  user_id      text        NOT NULL CHECK (user_id <> ''),
  plan         text        NOT NULL REFERENCES plans CHECK (plan <> 'free'),
  seats        smallint    NOT NULL DEFAULT 1 CHECK (seats BETWEEN 1 AND 50),
  amount_paisa int         NOT NULL CHECK (amount_paisa > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL DEFAULT now() + interval '1 hour'
);
CREATE INDEX checkouts_by_org ON checkouts (org_id, created_at DESC);

-- One row per try at paying: a card and a Raast QR for one checkout are two.
CREATE TABLE payments (
  tracker     text        PRIMARY KEY CHECK (tracker <> ''),   -- Safepay's ID for the payment
  checkout_id uuid        NOT NULL REFERENCES checkouts,
  org_id      text        NOT NULL CHECK (org_id <> ''),
  user_id     text        NOT NULL CHECK (user_id <> ''),
  method      text        NOT NULL CHECK (method IN ('card', 'raast')),
  status      text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'refunded')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  settled_at  timestamptz
);
CREATE INDEX payments_by_checkout ON payments (checkout_id);

-- Every webhook event handled, so a repeat does nothing.
CREATE TABLE payment_events (
  event_id    text        PRIMARY KEY CHECK (length(event_id) BETWEEN 1 AND 200),
  org_id      text        NOT NULL,
  user_id     text        NOT NULL,
  tracker     text        NOT NULL REFERENCES payments,
  type        text        NOT NULL CHECK (length(type) <= 100),
  outcome     text        NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- reference is Safepay's tracker, a JazzCash transaction ID or a seat code.
-- Unique, so one payment can never be used twice.
CREATE TABLE org_passes (
  pass_id    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     text        NOT NULL CHECK (org_id <> ''),
  plan       text        NOT NULL REFERENCES plans CHECK (plan <> 'free'),
  source     text        NOT NULL CHECK (source IN ('safepay', 'manual', 'seat')),
  reference  text        NOT NULL CHECK (length(reference) BETWEEN 1 AND 100),
  starts_at  timestamptz NOT NULL,
  ends_at    timestamptz NOT NULL CHECK (ends_at > starts_at),
  revoked_at timestamptz,
  UNIQUE (source, reference)
);
CREATE INDEX org_passes_by_org ON org_passes (org_id, ends_at DESC);

-- A tutor's seats. The row says whether a code was used, never by whom.
CREATE TABLE seats (
  code        text        PRIMARY KEY CHECK (code ~ '^[0-9A-F]{12}$'),
  org_id      text        NOT NULL CHECK (org_id <> ''),   -- the buyer
  user_id     text        NOT NULL CHECK (user_id <> ''),
  reference   text        NOT NULL,                         -- the payment that bought it
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL DEFAULT now() + interval '180 days',
  redeemed_at timestamptz,
  revoked_at  timestamptz
);
CREATE INDEX seats_by_org ON seats (org_id, created_at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['checkouts', 'payments', 'payment_events', 'seats'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY own_rows ON %I FOR ALL TO PUBLIC
      USING      (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true))
      WITH CHECK (org_id = current_setting('app.tenant_id', true) AND user_id = current_setting('app.user_id', true))$p$, t);
  END LOOP;
END
$$;
-- A pass is the org's, so it has no user.
ALTER TABLE org_passes ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_passes FORCE ROW LEVEL SECURITY;
CREATE POLICY own_passes ON org_passes FOR ALL TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The Worker can add these rows but not edit them, apart from a payment's status.
GRANT SELECT ON plans TO slate_app;
GRANT SELECT, INSERT ON checkouts, payments, payment_events, org_passes, seats TO slate_app;
GRANT UPDATE (status, settled_at) ON payments TO slate_app;

-- Adds one paid month, after any time the org already has. The webhook, a seat
-- code and the manual script all use this one function.
CREATE FUNCTION add_pass(p_org text, p_plan text, p_source text, p_reference text) RETURNS timestamptz
LANGUAGE plpgsql AS $$
DECLARE result timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('slate:passes:' || p_org));
  INSERT INTO org_passes (org_id, plan, source, reference, starts_at, ends_at)
  SELECT p_org, p_plan, p_source, p_reference, s.at, s.at + make_interval(days => p.days)
    FROM plans p,
         (SELECT greatest(now(), max(ends_at)) AS at FROM org_passes WHERE org_id = p_org AND revoked_at IS NULL) s
   WHERE p.plan = p_plan
  RETURNING ends_at INTO STRICT result;
  RETURN result;
END
$$;

-- 12 random hex digits a code: 48 bits, and tries are limited per person.
CREATE FUNCTION add_seats(p_org text, p_user text, p_reference text, p_count int) RETURNS SETOF text
LANGUAGE sql AS $$
  INSERT INTO seats (code, org_id, user_id, reference)
  SELECT upper(left(replace(gen_random_uuid()::text, '-', ''), 12)), p_org, p_user, p_reference FROM generate_series(1, p_count)
  RETURNING code
$$;

-- The four functions below run as the owner, because each needs one thing that
-- row-level security hides. Each does only that.

-- A payment link and Safepay's webhook carry no signed-in person, so these say
-- whose checkout or payment it is, from our own record.
CREATE FUNCTION checkout_owner(p_checkout uuid) RETURNS TABLE (org_id text, user_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT c.org_id, c.user_id FROM checkouts c WHERE c.checkout_id = p_checkout $$;

CREATE FUNCTION payment_owner(p_tracker text) RETURNS TABLE (org_id text, user_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT p.org_id, p.user_id FROM payments p WHERE p.tracker = p_tracker $$;

-- Uses a seat for the org in this transaction. NULL when the code is unknown,
-- used, refunded or too old: the caller is not told which.
CREATE FUNCTION redeem_seat(p_code text) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE me text := current_setting('app.tenant_id', true);
BEGIN
  IF coalesce(me, '') = '' THEN RAISE EXCEPTION 'no org in this transaction'; END IF;
  UPDATE seats SET redeemed_at = now()
   WHERE code = p_code AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > now();
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN add_pass(me, 'tutor_seats', 'seat', p_code);
END
$$;

-- Ends what a refunded payment bought, including seats other students used.
CREATE FUNCTION undo_payment(p_tracker text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM payments WHERE tracker = p_tracker AND org_id = current_setting('app.tenant_id', true)) THEN
    RAISE EXCEPTION 'not this org''s payment';
  END IF;
  UPDATE org_passes SET revoked_at = now()
   WHERE revoked_at IS NULL AND ((source = 'safepay' AND reference = p_tracker)
      OR (source = 'seat' AND reference IN (SELECT code FROM seats WHERE reference = p_tracker)));
  UPDATE seats SET revoked_at = now() WHERE reference = p_tracker AND revoked_at IS NULL;
END
$$;

REVOKE ALL ON FUNCTION add_pass, add_seats, checkout_owner, payment_owner, redeem_seat, undo_payment FROM PUBLIC;
GRANT EXECUTE ON FUNCTION add_pass, add_seats, checkout_owner, payment_owner, redeem_seat, undo_payment TO slate_app;

-- The chapter lock. A student without a pass sees only free chapters' packets,
-- passages and questions, whichever tool asks, plus questions they have already
-- answered, so old marks stay in their progress when a pass ends.
CREATE FUNCTION all_chapters() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM org_passes o JOIN plans p USING (plan)
     WHERE o.org_id = current_setting('app.tenant_id', true) AND p.all_chapters
       AND o.revoked_at IS NULL AND now() >= o.starts_at AND now() < o.ends_at)
$$;
CREATE VIEW free_slos AS
  SELECT o.slo_id FROM slos o JOIN subtopics USING (subtopic_id) JOIN topics t USING (topic_id) WHERE t.free;
GRANT SELECT ON free_slos TO slate_app;

ALTER TABLE slo_packets ENABLE ROW LEVEL SECURITY;
CREATE POLICY open_chapters ON slo_packets FOR SELECT TO slate_app
  USING ((SELECT all_chapters()) OR slo_id IN (SELECT slo_id FROM free_slos));
ALTER TABLE questions ENABLE ROW LEVEL SECURITY;
CREATE POLICY open_chapters ON questions FOR SELECT TO slate_app
  USING ((SELECT all_chapters()) OR slo_id IN (SELECT slo_id FROM free_slos) OR question_id IN (SELECT question_id FROM attempts));
ALTER TABLE passages ENABLE ROW LEVEL SECURITY;
CREATE POLICY open_chapters ON passages FOR SELECT TO slate_app
  USING ((SELECT all_chapters()) OR passage_id IN (SELECT m.passage_id FROM slo_source_passages m JOIN free_slos USING (slo_id)));
