-- A controlled door for removing an exact duplicate of a ledger row — and only that.
--
-- The ledger is immutable by trigger so a real transaction can never be rewritten. Removing a row that is an exact copy of
-- another (same amount, kind, note, reference and moment) is not a rewrite, but the door must not open for anything else:
-- the two delete triggers now raise unless `sync_state.deduping` is 1, and the only code that sets that flag is the duplicate
-- cleanup, which sets it and the apply window together, deletes, and puts both back in a finally. Normal writes, the merge,
-- and every other route still hit LEDGER_IMMUTABLE, and the update triggers are untouched: nothing can be rewritten.
ALTER TABLE sync_state ADD COLUMN deduping INTEGER NOT NULL DEFAULT 0 CHECK (deduping IN (0, 1));

DROP TRIGGER trg_ct_no_delete;
CREATE TRIGGER trg_ct_no_delete BEFORE DELETE ON capital_transactions
WHEN (SELECT deduping FROM sync_state WHERE id = 1) = 0
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: capital_transactions'); END;

DROP TRIGGER trg_pt_no_delete;
CREATE TRIGGER trg_pt_no_delete BEFORE DELETE ON profit_transactions
WHEN (SELECT deduping FROM sync_state WHERE id = 1) = 0
BEGIN SELECT RAISE(ABORT, 'LEDGER_IMMUTABLE: profit_transactions'); END;
