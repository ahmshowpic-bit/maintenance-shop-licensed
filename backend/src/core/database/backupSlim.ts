/**
 * What a backup must NOT carry: the bookkeeping that only exists to keep the two devices in step.
 *
 * The backup is a copy of the whole database, and the sync machinery had grown to ~92% of it (a 30-day change
 * journal of ~6.8 KB per change, per-row baselines, provenance). None of that is the shop's data: it is what the
 * exchange needs, it is rebuilt from Firestore and from the rows themselves, and it has no business travelling in
 * a file the owner keeps on Drive or a USB stick.
 *
 * The rule for this list is narrow, and every entry has to pass it: losing these rows cannot change what either
 * device believes about shop data, cannot create a duplicate and cannot lose a movement. So the tables that hold
 * IDENTITY (sync_uid, sync_uid_peer), the AGREED BASELINE (sync_row), PROVENANCE (sync_field_state), the POSITION
 * (sync_cursor, sync_peer) and the EXACTLY-ONCE ledger (sync_applied_change) all stay: without them a restore
 * either re-publishes the whole shop as new rows or cannot tell a row from a different row.
 *
 * A backup written with this list is still a complete, valid database: the tables exist and are empty, so every
 * code path sees what a fresh install sees, migrations do not re-run, and an older build restores it unchanged.
 */
import fs from 'node:fs';
import Database from 'better-sqlite3-multiple-ciphers';

/** Emptied completely: journals, display logs and transfer scratch. */
export const BACKUP_EXCLUDED_TABLES = [
  'change_log',            // 021/031/053/055/057 — this device's outbound journal (the bulk of the file)
  'sync_recent',           // 035 — "what moved lately", a display list capped at 14 days
  'sync_review',           // 053 — the clear log of values that lost a field decision
  'sync_bootstrap_stage',  // 053 — the computer's staged snapshot rows (scratch for one transfer)
  'sync_bootstrap_chunk',  // 053 — chunks already applied (resume position of one transfer)
] as const;

/** Emptied partially: only the rows whose question or report is already answered. */
export const BACKUP_EXCLUDED_ROWS: ReadonlyArray<{ tbl: string; where: string; what: string }> = [
  { tbl: 'sync_conflict', where: 'resolved_at IS NOT NULL', what: 'settled questions' },
  { tbl: 'sync_notice', where: 'resolved_at IS NOT NULL', what: 'answered delete notices' },
  { tbl: 'sync_report', where: 'seen_at IS NOT NULL', what: 'reports he has already read' },
  { tbl: 'sync_duplicate', where: 'decided_at IS NOT NULL', what: 'decided duplicate pairs' },
  { tbl: 'sync_suspect', where: 'dismissed_at IS NOT NULL', what: 'dismissed suspect payments' },
  { tbl: 'sync_dropped', where: 'restored_id IS NOT NULL', what: 'dropped copies he put back' },
];

export interface SlimReport {
  bytesBefore: number; bytesAfter: number;
  /** rows removed, per table */
  rows: Record<string, number>;
  vacuumed: boolean;
}

/**
 * Removes the excluded rows from a COPY of the database and compacts it.
 *
 * Runs on the copy the backup is being made from (never on the live file), with the database key so it can open it,
 * and VACUUMs so the space the journal occupied is actually given back — deleting rows alone leaves the pages in the
 * file, which is exactly how a shop database reaches 77 MB with a few thousand rows in it.
 *
 * Any failure here fails the backup: a copy we could not slim is not silently shipped whole, and nothing on disk is
 * touched because the caller only reads this file.
 */
export function slimBackupCopy(copyPath: string, key: Buffer, opts: { plaintext?: boolean } = {}): SlimReport {
  const bytesBefore = fs.statSync(copyPath).size;
  const rows: Record<string, number> = {};
  const db = new Database(copyPath);
  let vacuumed = false;
  try {
    db.pragma(`cipher = 'sqlcipher'`);
    db.pragma(`key = "x'${key.toString('hex')}'"`);
    db.prepare('SELECT count(*) FROM sqlite_master').get();       // wrong key => "file is not a database"
    db.pragma('journal_mode = DELETE');                            // the image must be one file
    db.pragma('foreign_keys = OFF');                               // nothing here is referenced; a missing table is not an error
    const wipe = db.transaction(() => {
      for (const tbl of BACKUP_EXCLUDED_TABLES) {
        try { rows[tbl] = db.prepare(`DELETE FROM "${tbl}"`).run().changes; } catch { /* table absent on an old schema */ }
      }
      for (const r of BACKUP_EXCLUDED_ROWS) {
        try { rows[r.tbl] = (rows[r.tbl] ?? 0) + db.prepare(`DELETE FROM "${r.tbl}" WHERE ${r.where}`).run().changes; } catch { /* absent */ }
      }
    });
    wipe();
    db.pragma('wal_checkpoint(TRUNCATE)');
    // A v3 backup carries the image in the clear (gzipped and encrypted afterwards), so the key comes off here.
    if (opts.plaintext) db.pragma(`rekey = ''`);
    db.exec('VACUUM');
    vacuumed = true;
  } finally { db.close(); }
  return { bytesBefore, bytesAfter: fs.statSync(copyPath).size, rows, vacuumed };
}

/** Which tables a backup image leaves out — shared with the export path so both sides agree. */
export const isBackupExcludedTable = (name: string): boolean =>
  (BACKUP_EXCLUDED_TABLES as readonly string[]).includes(name);
