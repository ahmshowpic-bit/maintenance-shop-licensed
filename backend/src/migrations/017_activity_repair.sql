-- 017_activity_repair: which device a logged change was about, so the end-of-shift summary can name the device (code + model) next to the person.
ALTER TABLE activity_log ADD COLUMN repair_id INTEGER;   -- repairs.id, for received / quick / ready / delivered / payment; NULL for any other change
