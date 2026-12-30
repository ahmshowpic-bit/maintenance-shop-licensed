import crypto from 'node:crypto';
import type { Db } from '../../core/database/connection';

/**
 * Fingerprint of the shop's DATA (rows of every table), used by the «only if the data changed» check.
 *
 * Bookkeeping is left out on purpose: the activity log, the security log, the last-login stamp and the local-backup stamp
 * change on their own (a login, a page view, a local backup) and must never count as «the shop's data changed».
 * Read-only, one pass, and cheap: no table here holds files (photos stay on the phone).
 *
 * This is the gate that decides whether an automatic copy happens at all, so the bytes it hashes are a contract: the same
 * rows, in the same order, hashed the same way. A change here that made it report «no change» when there was one would lose
 * a backup silently. It was rewritten to hash one buffer per page instead of three calls per cell — the bytes are exactly
 * the same in exactly the same order (the digest is identical; tests/backupOffMainThread_smoke.ts proves it against the old
 * per-cell walk), and the walk itself can now run on the packing worker so none of it happens on the thread that serves the
 * screens.
 */
export const SIGNATURE_NOISE_TABLES = new Set(['activity_log', 'security_events']);
/**
 * Bookkeeping stamps, never the shop's data. The backup's own coordination rows (claim / done, its own and the phone's
 * through the presence heartbeat) are written BY a backup: counting them made the next day's check see a change that
 * was only the last backup's own footprint, so a copy went up every day whether or not he had touched anything.
 */
export const SIGNATURE_NOISE_SETTINGS = new Set([
  'last_manager_login_at', 'last_backup_at',
  'backup_claim_day', 'backup_claim_at', 'backup_done_day', 'backup_done_at',
  'backup_peer_claim_day', 'backup_peer_claim_at', 'backup_peer_done_day', 'backup_peer_done_at',
  'sync_presence_own_at', 'sync_presence_peer_at',
]);

/** How many rows are read before the loop yields to the event loop (and how much is hashed in one call). */
const PAGE = 2000;

export async function dataSignature(db: Db): Promise<string> {
  const h = crypto.createHash('sha256');
  // every real table, but not SQLite's own and not the FTS index (items_fts and its shadow tables mirror the items table)
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '%\\_fts%' ESCAPE '\\' ORDER BY name",
  ).all() as Array<{ name: string }>;
  for (const { name } of tables) {
    if (SIGNATURE_NOISE_TABLES.has(name)) continue;
    h.update(`#${name}\u0000`);
    if (name === 'settings') {
      const rows = db.prepare('SELECT key, value FROM settings ORDER BY key').all() as Array<{ key: string; value: string }>;
      for (const r of rows) { if (!SIGNATURE_NOISE_SETTINGS.has(r.key)) h.update(`${r.key}\u0000${r.value}\u0000`); }
      continue;
    }
    let lastId = 0;
    for (;;) {
      const rows = db.prepare(`SELECT rowid AS __rowid, * FROM "${name}" WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}`).raw().all(lastId) as unknown[][];
      if (!rows.length) break;
      // One string per page instead of three hash calls per cell. Concatenated updates hash exactly the bytes that separate
      // updates would have hashed, in the same order, so the digest is unchanged; only the number of calls drops.
      const parts: string[] = [];
      for (const row of rows) {
        lastId = Number(row[0]);
        // the rowid is a paging handle, not data: it is not part of the fingerprint
        for (let c = 1; c < row.length; c++) parts.push(row[c] === null ? '\u0001' : `\u0002${String(row[c])}`, '\u0000');
      }
      h.update(parts.join(''));
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  return h.digest('hex');
}
