-- 061_sync_waiting_close: record a reversible closure without deleting the waiting row or changing its evidence.
ALTER TABLE sync_waiting ADD COLUMN closed_at TEXT;
ALTER TABLE sync_waiting ADD COLUMN closed_reason TEXT;
