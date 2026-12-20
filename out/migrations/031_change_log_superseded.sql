-- 031_change_log_superseded: a journal entry that a settled row made obsolete.
-- When the owner settles a disagreement («احتفظ بقيمة الموبايل»), the other device takes that value; its own unsent entry
-- for the same row would then put the old value back on the next exchange. The entry is not deleted (the journal is the
-- record of what happened) and not marked sent (it never was): it is superseded, and superseded entries never travel.
ALTER TABLE change_log ADD COLUMN superseded_at TEXT;
