-- 059_journal_window_since: a paused journal now says WHEN it was paused, so a flag left behind by a killed process is
-- detectable instead of assumed. It is cleared at every start, and the sweep repairs rows recorded while it was up.
ALTER TABLE sync_state ADD COLUMN since TEXT;
