-- @requires: fts5-trigram
-- 060_repairs_search_fts: OPTIONAL accelerator for the repairs list search. Skipped (and retried next
-- start) if the SQLite build lacks FTS5/trigram; the search then falls back to LIKE transparently, exactly
-- as 007 does for the inventory.
--
-- Why trigram and not the default unicode61 tokenizer: the search it replaces is LIKE '%…%', which matches
-- inside a word. unicode61 indexes whole words and would stop finding «شاش» inside «شاشة» — the results would
-- quietly change. A trigram index is a substring index, so the same query keeps finding the same rows.
--
-- One column per field it searches today, never one concatenated blob: a query must not be able to match
-- across the boundary between the device code and the fault text, which the old per-column LIKE could not do.
--   device_code   raw, exactly what `device_code LIKE '%q%'` looked at
--   problem       raw, exactly what `problem LIKE '%q%'` looked at
--   model_compact the model with spaces and dashes removed, exactly what the compact LIKE looked at
CREATE VIRTUAL TABLE IF NOT EXISTS repairs_fts USING fts5(
  device_code, problem, model_compact, tokenize='trigram'
);

-- Built here for the rows that already exist, and re-runnable: a second run empties and refills instead of
-- doubling every row. (An FTS5 'rebuild' only exists for external-content tables, and this one stores its own.)
DELETE FROM repairs_fts;
INSERT INTO repairs_fts(rowid, device_code, problem, model_compact)
  SELECT id, COALESCE(device_code, ''), COALESCE(problem, ''),
         REPLACE(REPLACE(COALESCE(device_model, ''), ' ', ''), '-', '')
  FROM repairs;

-- Kept in step by the table itself, so no code path can forget it: the phone's own edits, the sync apply and
-- the bulk bootstrap all write repairs and all pass through these triggers.
CREATE TRIGGER IF NOT EXISTS trg_repairs_fts_ai AFTER INSERT ON repairs BEGIN
  INSERT INTO repairs_fts(rowid, device_code, problem, model_compact)
  VALUES (new.id, COALESCE(new.device_code, ''), COALESCE(new.problem, ''),
          REPLACE(REPLACE(COALESCE(new.device_model, ''), ' ', ''), '-', ''));
END;
CREATE TRIGGER IF NOT EXISTS trg_repairs_fts_ad AFTER DELETE ON repairs BEGIN
  DELETE FROM repairs_fts WHERE rowid = old.id;
END;
CREATE TRIGGER IF NOT EXISTS trg_repairs_fts_au AFTER UPDATE OF device_code, problem, device_model ON repairs BEGIN
  DELETE FROM repairs_fts WHERE rowid = old.id;
  INSERT INTO repairs_fts(rowid, device_code, problem, model_compact)
  VALUES (new.id, COALESCE(new.device_code, ''), COALESCE(new.problem, ''),
          REPLACE(REPLACE(COALESCE(new.device_model, ''), ' ', ''), '-', ''));
END;
