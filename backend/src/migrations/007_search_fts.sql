-- @requires: fts5-trigram
-- 007_search_fts: OPTIONAL accelerator. Skipped (and retried next start) if the
-- SQLite build lacks FTS5/trigram; search then falls back to LIKE transparently.
CREATE VIRTUAL TABLE items_fts USING fts5(
  search_text, content='items', content_rowid='id', tokenize='trigram'
);
INSERT INTO items_fts(items_fts) VALUES ('rebuild');

CREATE TRIGGER trg_items_fts_ai AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(rowid, search_text) VALUES (new.id, new.search_text);
END;
CREATE TRIGGER trg_items_fts_ad AFTER DELETE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, search_text) VALUES ('delete', old.id, old.search_text);
END;
CREATE TRIGGER trg_items_fts_au AFTER UPDATE OF search_text ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, search_text) VALUES ('delete', old.id, old.search_text);
  INSERT INTO items_fts(rowid, search_text) VALUES (new.id, new.search_text);
END;
