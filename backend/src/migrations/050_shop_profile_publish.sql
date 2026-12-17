-- The shop's own row was created before the journal knew about it.
--
-- 046 inserts the row and creates its journal triggers in the same file, in that order: the INSERT ran while the triggers did
-- not exist yet, so the computer's real name (migrated from the old settings keys) was never written to change_log and was
-- never published. The phone kept its own empty row with the empty stamp, lost nothing, gained nothing, and its «بيانات المحل»
-- card stayed empty while the computer showed the name.
--
-- One row, touched once: the update trigger fires (the apply window is closed while migrations run) and queues exactly that
-- row. Nothing else is re-published — this statement names one table and one id.
-- Only a row that actually carries something he typed is queued: a fresh install holds an empty row, and putting that in the
-- journal on every install would be noise the other device has to read and throw away.
UPDATE shop_profile SET updated_at = updated_at
WHERE id = 1 AND (name <> '' OR phone <> '' OR address <> '');
