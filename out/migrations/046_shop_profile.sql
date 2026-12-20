-- The shop's own details travel like every other row.
--
-- They used to live in three local-only `settings` keys (shop_name / shop_phone / shop_address), which is why the phone's
-- «بيانات المحل» card stayed empty while the computer had the name filled in: `settings` is never shipped. One row, id = 1,
-- in a table that IS shipped — so the name, the phone and the address arrive with the rest of the shop.
--
-- The row this device already holds moves in as it is, and its timestamp is the age of the values it came from: a fresh
-- phone therefore has an empty, very old row, and the computer's real one wins the first time they meet. The old keys are
-- left untouched (nothing is destroyed, and an older build still finds them); the repository simply reads this table now.
CREATE TABLE shop_profile (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  name       TEXT NOT NULL DEFAULT '',
  phone      TEXT NOT NULL DEFAULT '',
  address    TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

INSERT INTO shop_profile (id, name, phone, address, updated_at)
SELECT 1,
       COALESCE((SELECT value FROM settings WHERE key = 'shop_name'), ''),
       COALESCE((SELECT value FROM settings WHERE key = 'shop_phone'), ''),
       COALESCE((SELECT value FROM settings WHERE key = 'shop_address'), ''),
       -- Only a value he actually typed carries an age. The three keys are seeded empty on every install, and their
       -- install-time stamp would otherwise make a fresh phone look newer than the computer that holds the real name —
       -- the computer's details would lose on the first exchange and the card would stay empty.
       COALESCE((SELECT MAX(updated_at) FROM settings WHERE key IN ('shop_name','shop_phone','shop_address') AND value <> ''), '');

CREATE TRIGGER trg_changelog_shop_profile_ai AFTER INSERT ON shop_profile WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('shop_profile', new.id, 'insert', null); END;
CREATE TRIGGER trg_changelog_shop_profile_au AFTER UPDATE ON shop_profile WHEN (SELECT applying FROM sync_state WHERE id = 1) = 0
BEGIN INSERT INTO change_log (tbl, row_id, op, actor) VALUES ('shop_profile', new.id, 'update', null); END;
