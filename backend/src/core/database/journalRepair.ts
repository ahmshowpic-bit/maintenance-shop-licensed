import type { Db, DbCapabilities } from './connection';
import { referenceObjects } from './ensureSchema';

/**
 * Puts the change journal back into a working state on a database whatever its history.
 *
 * The journal is what the exchange sends: `change_log` is written by triggers, and those triggers only fire while
 * `sync_state.applying = 0`. Two things can leave a real shop database writing nothing at all, silently:
 *
 *   • the one `sync_state` row is missing. Every trigger's WHEN clause then compares NULL with 0, which is never true,
 *     so no change is ever recorded and every exchange honestly reports "nothing new" while his edits pile up unsent.
 *   • the triggers exist but not as this build writes them (a database that came from another program, or from a build
 *     whose trigger text differed). The migrator cannot help — the migration that created them is already recorded as
 *     applied — and `ensureSchemaObjects` deliberately never replaces an object that exists.
 *
 * So this runs at every start, independent of the schema version: it makes sure the state row is there, and it rebuilds
 * every journal trigger from the text the shipped migrations carry. Triggers hold no data, so replacing them costs
 * nothing and can lose nothing. If the shipped migrations carry no journal triggers at all, nothing is dropped.
 */
export interface JournalRepair {
  /** the sync_state row had to be created (its absence is why nothing was recorded) */
  stateRowCreated: boolean;
  /** triggers rebuilt from the shipped migration text */
  triggers: number;
  /** the state row's apply flag was found stuck open, which also silences the journal */
  windowWasOpen: boolean;
  failed: Array<{ name: string; error: string }>;
}

const JOURNAL_TRIGGER = /^trg_changelog_/i;

export function repairJournal(db: Db, migrationsDir: string, capabilities: DbCapabilities): JournalRepair {
  const result: JournalRepair = { stateRowCreated: false, triggers: 0, windowWasOpen: false, failed: [] };

  // 1. the state row the triggers read. Created without touching an existing one.
  try {
    const before = db.prepare('SELECT applying FROM sync_state WHERE id = 1').get() as { applying: number } | undefined;
    if (!before) {
      db.prepare('INSERT OR IGNORE INTO sync_state (id, applying) VALUES (1, 0)').run();
      result.stateRowCreated = true;
    } else if (before.applying !== 0) {
      result.windowWasOpen = true;
    }
  } catch (e) {
    result.failed.push({ name: 'sync_state', error: e instanceof Error ? e.message : String(e) });
  }

  // 2. the triggers themselves, from the shipped text, so a definition this build does not recognise cannot survive.
  const reference = referenceObjects(migrationsDir, capabilities).filter((o) => o.type === 'trigger' && JOURNAL_TRIGGER.test(o.name));
  if (!reference.length) {
    result.failed.push({ name: 'trg_changelog_*', error: 'the shipped migrations carry no journal triggers; nothing was replaced' });
    return result;
  }
  for (const o of reference) {
    try {
      db.transaction(() => {
        db.exec(`DROP TRIGGER IF EXISTS "${o.name}"`);
        db.exec(o.sql);
      })();
      result.triggers++;
    } catch (e) {
      result.failed.push({ name: o.name, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return result;
}

/**
 * One line for the log: what the journal holds, whether the apply window is open, and the journal triggers counted per
 * table — a table whose count is short is the gap a bare total hides. Read BEFORE any repair, so a silenced journal and
 * a healthy one do not read the same.
 */
export function journalState(db: Db): string {
  try {
    const j = db.prepare(`SELECT COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN sent_at IS NULL AND superseded_at IS NULL THEN 1 ELSE 0 END), 0) AS unsent,
        COALESCE(SUM(CASE WHEN sent_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS sent,
        COALESCE(SUM(CASE WHEN superseded_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS superseded FROM change_log`)
      .get() as { total: number; unsent: number; sent: number; superseded: number };
    const st = db.prepare('SELECT applying FROM sync_state WHERE id = 1').get() as { applying: number } | undefined;
    const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_changelog_%'").all() as Array<{ name: string }>;
    const per = new Map<string, number>();
    for (const t of triggers) {
      const m = /^trg_changelog_(.+)_(ai|au|ad)$/.exec(t.name);
      if (m) per.set(m[1]!, (per.get(m[1]!) ?? 0) + 1);
    }
    const tables = [...per.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([t, n]) => `${t} ${n}`).join(', ');
    return `journal ${j.total} rows (${j.unsent} unsent, ${j.sent} sent, ${j.superseded} superseded), applying ${st ? st.applying : 'NO sync_state ROW'}, `
      + `changelog triggers ${triggers.length} on ${per.size} tables [${tables}]`;
  } catch (e) {
    return `journal unreadable: ${(e as Error).message}`;
  }
}

/**
 * Proves on THIS database that an UPDATE is recorded, using one of its own reference rows and a transaction that is
 * rolled back: an insert was getting through while a status change was not, and no count of triggers can tell those two
 * apart. Setting a column to itself still fires the AFTER UPDATE trigger, so the probe changes nothing and needs no row
 * of its own. `recorded` is -1 when the database had no row to try.
 */
export function journalUpdateSelfTest(db: Db): { table: string | null; recorded: number } {
  const count = (): number => (db.prepare('SELECT COUNT(*) AS n FROM change_log').get() as { n: number }).n;
  // a column that exists on each table, set to itself: the statement touches the row without changing it
  const candidates: Array<[string, string]> = [['categories', 'name'], ['device_models', 'name'], ['items', 'name'], ['customers', 'name'], ['repairs', 'status']];
  for (const [table, column] of candidates) {
    let has = false;
    try { has = !!(db.prepare(`SELECT 1 AS x FROM "${table}" LIMIT 1`).get()); } catch { has = false; }
    if (!has) continue;
    let recorded = -1;
    try {
      db.transaction(() => {
        const before = count();
        db.prepare(`UPDATE "${table}" SET "${column}" = "${column}" WHERE id = (SELECT MIN(id) FROM "${table}")`).run();
        recorded = count() - before;
        throw new Error('rollback: the probe must not change anything');
      })();
    } catch { /* the rollback is the point */ }
    return { table, recorded };
  }
  return { table: null, recorded: -1 };
}
