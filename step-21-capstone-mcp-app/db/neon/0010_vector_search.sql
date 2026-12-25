-- 0010: search by meaning (book lessons 19.13 to 19.16).
--
-- Until now the server can only answer questions it can COMPUTE: sums, counts,
-- filters over rows. "What do I owe this customer?" is arithmetic. "How much
-- off can I give a returning customer?" is not: it is a lookup in a policy
-- document, in the customer's own words. So documents become rows:
--
--   policy_documents  one row per document (a company's returns policy)
--   policy_passages   one row per RULE of that document, carrying the numbers
--                     that describe its meaning (the embedding) and the line it
--                     came from, so an answer can point at it
--
-- and products gains a one-sentence description, so a product can be found by
-- what it is FOR instead of only by its exact name.
--
-- The extension. `vector` is pgvector: the vector type, the <=> distance
-- operator and the index types. CREATE EXTENSION runs PER DATABASE, which is
-- why db:migrate:all applies this file to every tenant database - a company in
-- its own database must have the same schema as everybody else.
--
-- vector(1024) fixes the dimension to match the model: bge-m3 returns 1,024
-- numbers, and a column of any other width would REFUSE the data instead of
-- storing it wrong (book 19.14).
--
-- One passage per rule. (document_id, line) is part of the key, so the
-- citation an answer gives - "discounts.md, line 4" - is a lookup, not a guess.
--
-- Company in every key, as always: primary keys are (org_id, document_id) and
-- (org_id, document_id, line), the foreign key carries org_id too, and both
-- new tables get the same row-level security as the business tables (0007).
--
-- embedding_model is stored with every passage (19.16): embeddings are only
-- comparable inside ONE model's space, so a search that meets a passage from a
-- different model says so and stops, instead of comparing numbers that mean
-- nothing together.
--
-- No vector index in this file. With a few dozen passages per company the
-- database finds the nearest by looking at every row OF THAT COMPANY, which is
-- both exact and fast. The HNSW index arrives in prompt 8, measured with
-- EXPLAIN before and after.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS policy_documents (
  org_id       text        NOT NULL,
  document_id  text        NOT NULL,  -- a slug, e.g. 'discounts'
  title        text        NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE IF NOT EXISTS policy_passages (
  org_id           text   NOT NULL,
  document_id      text   NOT NULL,
  line             integer NOT NULL CHECK (line > 0),
  content          text   NOT NULL,
  -- The model that produced the numbers, named on every row (19.16). No
  -- default on purpose: an insert must say which model's space it is writing
  -- into, and a search can filter on it instead of assuming.
  embedding_model  text   NOT NULL CHECK (embedding_model <> ''),
  embedding        vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id)
    REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- Replacing a document deletes its passages by (org_id, document_id); the join
-- from a passage to its title goes the same way. No vector index here: see the
-- note at the top of this file.
CREATE INDEX IF NOT EXISTS policy_passages_document_idx
  ON policy_passages (org_id, document_id);

ALTER TABLE products ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

-- The sentences. Hand-written here rather than generated, one plain sentence
-- per sample product, so search by meaning has something true and concrete to
-- work on. The embedding for these is filled in later by `npm run embed`
-- (prompt 4); this file only writes text.
CREATE TEMP TABLE sample_product_descriptions (
  product_name text PRIMARY KEY,
  description  text NOT NULL
) ON COMMIT DROP;

INSERT INTO sample_product_descriptions (product_name, description) VALUES
  ('A5 Notebook (pack of 10)',          'Pocket-size A5 notebooks sold in packs of ten with lined pages, for staff notes and site visits.'),
  ('Ballpoint Pens (box of 50)',        'Blue ballpoint pens sold in boxes of fifty, the everyday pen for a counter or a desk.'),
  ('Cash Drawer',                       'A locked under-counter cash drawer with a coin tray, for taking cash at the till.'),
  ('Copy Paper A4 (ream)',              'Standard white A4 copy paper sold by the ream, for everyday printing and photocopying.'),
  ('Heavy Duty Stapler',                'A heavy-duty stapler that punches through thick stacks of paper, for shipping desks and filing.'),
  ('Label Printer',                     'A thermal label printer that prints address and barcode labels without ink, for packing and shipping.'),
  ('Packing Tape (6 rolls)',            'Strong clear packing tape sold in rolls of six, for sealing cartons and boxes.'),
  ('Shipping Labels (500)',             'A box of five hundred self-adhesive shipping labels sized for parcel carriers and barcode printers.'),
  ('Thermal Receipt Rolls (box of 20)', 'A box of twenty thermal receipt rolls for till and card machines, no ink required.'),
  ('USB Barcode Scanner',               'A handheld USB barcode scanner that reads product and SKU codes instantly, for stock counts and checkout.');

-- Products is already under row-level security (0007), so an UPDATE has to run
-- AS ONE COMPANY. The owner has BYPASSRLS today (NOTES.md, prompt 6); set the
-- company anyway, so this keeps working the day the owner loses it - the rule
-- 0007 states for every script that writes rows.
DO $$
DECLARE
  v_org  text;
  v_left integer;
BEGIN
  FOR v_org IN SELECT DISTINCT org_id FROM products ORDER BY 1 LOOP
    PERFORM set_config('app.tenant_id', v_org, true);

    UPDATE products AS p
       SET description = d.description
      FROM sample_product_descriptions AS d
     WHERE p.name = d.product_name
       AND p.description IS DISTINCT FROM d.description;

    -- Safety check, per company: if a sample product still has no sentence,
    -- the sentences and the data have drifted apart and search would silently
    -- skip those products.
    SELECT count(*) INTO v_left
      FROM products AS p
      JOIN sample_product_descriptions AS d ON d.product_name = p.name
     WHERE p.description IS NULL;
    IF v_left > 0 THEN
      RAISE EXCEPTION 'product descriptions missing for company %: % rows', v_org, v_left;
    END IF;
  END LOOP;
END
$$;

-- The connector role reads documents, and add_policy_document rewrites ONE
-- document's passages inside one transaction (upsert the document, delete its
-- old passages, insert the new). It gets DELETE on the passages for that
-- reason, and never on the document row itself: the tool replaces a document's
-- contents, it does not drop documents. It cannot CREATE tables or TRUNCATE
-- (0006 took both), so this only confirms what it may do here.
GRANT SELECT, INSERT, UPDATE ON policy_documents TO stockroom_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON policy_passages TO stockroom_app;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON policy_documents FROM stockroom_app;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON policy_passages FROM stockroom_app;

-- TRUNCATE is not a row operation, so row-level security never sees it: it
-- would empty the table for EVERY company. Same treatment as 0007 and 0009 -
-- from PUBLIC, from the connector role, and from whoever runs this migration.
REVOKE TRUNCATE ON policy_documents, policy_passages FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format('REVOKE TRUNCATE ON policy_documents, policy_passages FROM %I', current_user);
END
$$;

-- Row-level security, exactly as on the business tables (0007): enabled,
-- forced (so it applies to the table's owner too), one policy for everyone.
-- TO PUBLIC, not only TO stockroom_app, for the same reason as 0007: a policy
-- for one role leaves every other role with no policy at all, which under
-- FORCE means "no rows" for them and invites someone to "fix" it with a
-- permissive policy later. One rule, for everyone.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['policy_documents', 'policy_passages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      $p$CREATE POLICY tenant_isolation ON %I
           AS PERMISSIVE
           FOR ALL
           TO PUBLIC
           USING      (org_id = current_setting('app.tenant_id', true))
           WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$,
      t);
  END LOOP;
END
$$;
