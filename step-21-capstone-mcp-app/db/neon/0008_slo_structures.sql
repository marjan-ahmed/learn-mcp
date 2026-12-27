-- 0008: the structures an SLO's card draws.
--
-- A structure is a SMILES string, a short text code for a molecule. The card
-- draws it, so no picture is stored or copied from a book. The loader refuses a
-- string the card can't draw. Subjects without molecules simply have none.
CREATE TABLE slo_structures (
  slo_id   int      NOT NULL REFERENCES slos ON DELETE CASCADE,
  position smallint NOT NULL CHECK (position > 0),
  name     text     NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  smiles   text     NOT NULL CHECK (smiles ~ '^[][A-Za-z0-9=#()-]{1,120}$'),
  note     text     CHECK (length(note) <= 160),
  PRIMARY KEY (slo_id, position)
);
GRANT SELECT ON slo_structures TO slate_app;
