-- 016_activity_kind: what a logged change MEANT (device received / marked ready / delivered / quick repair / payment), so the
-- end-of-shift summary can say who repaired, who delivered and who collected, not only how many things somebody saved.

ALTER TABLE activity_log ADD COLUMN kind   TEXT;      -- 'received' | 'ready' | 'delivered' | 'quick' | 'payment' | NULL (any other change)
ALTER TABLE activity_log ADD COLUMN amount INTEGER;   -- piastres, only for 'payment'
