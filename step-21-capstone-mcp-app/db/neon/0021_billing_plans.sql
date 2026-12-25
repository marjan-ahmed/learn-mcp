-- 0021: plans, and which company is on which one (step 20).
--
-- Four tables. They are used only in the SHARED database, like `tenants`: an
-- enterprise company's plan is a contract, not a Stripe subscription. The
-- dedicated databases get the same tables, so schemas never drift.
--
--   plans              what each plan allows and costs. The same for everyone,
--                      so no org_id; the Worker may only read it.
--   company_plans      one row per company that ever paid. No row means Free.
--                      ONLY the Stripe webhook (src/billing/webhook.ts) writes it.
--   checkout_sessions  which company each Checkout session was made for, written
--                      by the server when an admin starts one. This record, never
--                      the session's metadata, says whose plan a payment changes.
--   stripe_events      every Stripe event already handled, so the same event
--                      delivered twice changes the plan once.

CREATE TABLE IF NOT EXISTS plans (
  plan                text    PRIMARY KEY CHECK (plan IN ('free', 'pro', 'team')),
  name                text    NOT NULL,
  price_cents         integer NOT NULL CHECK (price_cents >= 0),
  -- Per company, per calendar month (UTC).
  monthly_calls       integer NOT NULL CHECK (monthly_calls >= 0),
  monthly_reports     integer NOT NULL CHECK (monthly_reports >= 0),
  monthly_import_rows integer NOT NULL CHECK (monthly_import_rows >= 0),
  -- Written by `npm run stripe:setup`, because each Stripe sandbox has its own IDs.
  stripe_price_id     text    UNIQUE
);

INSERT INTO plans (plan, name, price_cents, monthly_calls, monthly_reports, monthly_import_rows) VALUES
  ('free', 'Free',    0,   200,   0,      0),
  ('pro',  'Pro',  2900,  5000,  20,  20000),
  ('team', 'Team', 9900, 25000, 100, 100000)
ON CONFLICT (plan) DO NOTHING;

CREATE TABLE IF NOT EXISTS company_plans (
  org_id                 text        PRIMARY KEY,
  plan                   text        NOT NULL REFERENCES plans (plan),
  -- Stripe's own word for the subscription: active, past_due, canceled, ...
  status                 text        NOT NULL CHECK (length(status) BETWEEN 1 AND 40),
  stripe_customer_id     text        NOT NULL,
  stripe_subscription_id text        NOT NULL UNIQUE,
  -- When the newest applied event was created AT STRIPE. Older ones are ignored.
  last_event_at          timestamptz NOT NULL,
  updated_at             timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS checkout_sessions (
  session_id text        PRIMARY KEY CHECK (length(session_id) BETWEEN 1 AND 255),
  org_id     text        NOT NULL,
  plan       text        NOT NULL REFERENCES plans (plan),
  user_id    text        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS checkout_sessions_org_created ON checkout_sessions (org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS stripe_events (
  event_id      text        PRIMARY KEY CHECK (length(event_id) BETWEEN 1 AND 255),
  org_id        text        NOT NULL,
  type          text        NOT NULL,
  outcome       text        NOT NULL CHECK (outcome IN ('applied', 'stale', 'unpaid')),
  event_created timestamptz NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now()
);

-- The same protection as every table with an org_id: forced row-level security.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['company_plans', 'checkout_sessions', 'stripe_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I AS PERMISSIVE FOR ALL TO PUBLIC
         USING      (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t);
  END LOOP;
  -- TRUNCATE ignores row-level security, so nobody keeps it.
  FOREACH t IN ARRAY ARRAY['plans', 'company_plans', 'checkout_sessions', 'stripe_events'] LOOP
    EXECUTE format('REVOKE ALL ON %I FROM stockroom_app', t);
    EXECUTE format('REVOKE TRUNCATE ON %I FROM PUBLIC', t);
    EXECUTE format('REVOKE TRUNCATE ON %I FROM %I', t, current_user);
  END LOOP;
END
$$;

-- The least the Worker needs: limits are read only, records are never edited.
GRANT SELECT ON plans TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON company_plans TO stockroom_app;
GRANT SELECT, INSERT ON checkout_sessions, stripe_events TO stockroom_app;

-- The narrow lookups. A webhook arrives with no signed-in user, so no company
-- is set and row-level security hides every row above. These two functions run
-- with the owner's rights (SECURITY DEFINER; the owner has BYPASSRLS) and answer
-- one question: which company does this exact Stripe ID belong to? They return
-- the company ID and nothing else. The caller then sets that company with
-- forTenant and works under row-level security like everything else.
--
-- Two, not one: only the Checkout events name the session. A later renewal,
-- plan change or cancellation names the subscription, which company_plans
-- recorded when the Checkout event was applied.
--
-- search_path is empty and every name is written in full, so nobody can slip in
-- a table of the same name. test/rls-gaps.test.ts allows exactly these two.
CREATE OR REPLACE FUNCTION company_for_checkout_session(p_session_id text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$ SELECT org_id FROM public.checkout_sessions WHERE session_id = p_session_id $$;

CREATE OR REPLACE FUNCTION company_for_subscription(p_subscription_id text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$ SELECT org_id FROM public.company_plans WHERE stripe_subscription_id = p_subscription_id $$;

REVOKE ALL ON FUNCTION company_for_checkout_session(text), company_for_subscription(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION company_for_checkout_session(text), company_for_subscription(text) TO stockroom_app;
