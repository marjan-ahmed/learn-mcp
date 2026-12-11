-- 0012: each company's playbook (step 10, Skills over MCP).
--
-- A playbook is plain data an admin writes: the company's sales targets, its
-- product terms and the sign-off steps for a decision. The server turns it into
-- the `company-playbook` skill (src/skills), always as quoted data and never as
-- instructions to the model (src/playbook.ts renders it).
--
-- Three short lists of text, no markup and no code. The limits below are a
-- backstop: the tool's Zod schema already refuses more than 8, 10 and 8 lines,
-- and a line longer than 160, 200 and 160 characters. A database that holds
-- only short plain text can't be used to store a long hidden prompt, even by a
-- caller that skips the tool.
--
-- It lives in the company's own database, like company_settings (0009): shared
-- tables for shared-tier companies, the dedicated database for an enterprise
-- one. Same protection as every business table: org_id on the row, row-level
-- security forced on, one tenant_isolation policy for everyone.

CREATE TABLE IF NOT EXISTS company_playbooks (
  org_id        text        PRIMARY KEY,
  sales_targets text[]      NOT NULL DEFAULT '{}'
    CHECK (cardinality(sales_targets) <= 8  AND char_length(array_to_string(sales_targets, E'\n')) <= 1400),
  product_terms text[]      NOT NULL DEFAULT '{}'
    CHECK (cardinality(product_terms) <= 10 AND char_length(array_to_string(product_terms, E'\n')) <= 2200),
  signoff_steps text[]      NOT NULL DEFAULT '{}'
    CHECK (cardinality(signoff_steps) <= 8  AND char_length(array_to_string(signoff_steps, E'\n')) <= 1400),
  -- Who last changed it (a user id from the verified token), for the audit trail.
  updated_by    text        NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbooks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON company_playbooks;
CREATE POLICY tenant_isolation ON company_playbooks
  AS PERMISSIVE
  FOR ALL
  TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The tools read it and upsert it. Deleting a company's playbook is not a tool
-- action, so DELETE stays with the owner (an admin clears a list by saving an
-- empty one).
GRANT SELECT, INSERT, UPDATE ON company_playbooks TO stockroom_app;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON company_playbooks FROM stockroom_app;

-- TRUNCATE ignores row-level security, so take it from PUBLIC and the owner
-- too, exactly as 0007, 0008 and 0009 do.
REVOKE TRUNCATE ON company_playbooks FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format('REVOKE TRUNCATE ON company_playbooks FROM %I', current_user);
END
$$;
