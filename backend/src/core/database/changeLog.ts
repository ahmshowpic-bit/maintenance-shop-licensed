/**
 * The device's own change journal (migration 021). Every row change on this device is appended to change_log, in order,
 * with the table, the row id and the operation. A later sync reads it instead of comparing whole tables, and
 * `applying` marks the window where rows FROM another device are being written so they never bounce back.
 */
import type { ADb } from './adb';

export interface ChangeEntry { seq: number; at: string; tbl: string; rowId: number; op: 'insert' | 'update' | 'delete'; actor: string | null; docId?: string | null; rowJson?: string | null; baseJson?: string | null; wireJson?: string | null; frozenAt?: string | null }

/** Runs `work` with the journal paused: rows written from another device must not be logged as local changes. */
export async function withJournalPaused<T>(db: ADb, work: () => Promise<T>): Promise<T> {
  await db.run('UPDATE sync_state SET applying = 1 WHERE id = 1');
  try { return await work(); }
  finally { await db.run('UPDATE sync_state SET applying = 0 WHERE id = 1'); }
}

export async function pendingChanges(db: ADb, limit = 500): Promise<ChangeEntry[]> {
  const rows = await db.all<{ seq: number; at: string; tbl: string; row_id: number; op: ChangeEntry['op']; actor: string | null; doc_id: string | null; row_json: string | null; base_json: string | null; wire_json: string | null; frozen_at: string | null }>(
    'SELECT seq, at, tbl, row_id, op, actor, doc_id, row_json, base_json, wire_json, frozen_at FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL ORDER BY seq LIMIT ?', limit);
  return rows.map((r) => ({ seq: r.seq, at: r.at, tbl: r.tbl, rowId: r.row_id, op: r.op, actor: r.actor, docId: r.doc_id, rowJson: r.row_json, baseJson: r.base_json, wireJson: r.wire_json, frozenAt: r.frozen_at }));
}

/** How many changes are still waiting to reach the other device. */
export async function pendingCount(db: ADb): Promise<number> {
  return (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL'))?.n ?? 0;
}

/** Marks entries as delivered (another device has them now). */
export async function markSent(db: ADb, seqs: number[], at = new Date().toISOString()): Promise<number> {
  if (!seqs.length) return 0;
  const r = await db.run(`UPDATE change_log SET sent_at = ? WHERE sent_at IS NULL AND superseded_at IS NULL AND seq IN (SELECT value FROM json_each(?))`, at, JSON.stringify(seqs));
  return r.changes;
}

/** Housekeeping: delivered entries older than `keepDays` are dropped. Undelivered ones are never dropped. */
export async function pruneDelivered(db: ADb, keepDays = 30, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - keepDays * 86_400_000).toISOString();
  const r = await db.run('DELETE FROM change_log WHERE sent_at IS NOT NULL AND at < ?', cutoff);
  return r.changes;
}
