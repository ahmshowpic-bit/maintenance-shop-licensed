/**
 * The device's own change journal (migration 021). Every row change on this device is appended to change_log, in order,
 * with the table, the row id and the operation. A later sync reads it instead of comparing whole tables, and
 * `applying` marks the window where rows FROM another device are being written so they never bounce back.
 */
import type { ADb } from './adb';

export interface ChangeEntry { seq: number; at: string; tbl: string; rowId: number; op: 'insert' | 'update' | 'delete'; actor: string | null; docId?: string | null; rowJson?: string | null; baseJson?: string | null; wireJson?: string | null; frozenAt?: string | null }

/**
 * Runs `work` with the journal paused: rows written from another device must not be logged as local changes.
 * The flag carries the moment it was raised, so a flag left behind by a killed process is DETECTABLE instead of
 * assumed: `resetJournalWindow` clears it at startup and the sweep repairs whatever was recorded while it was up.
 */
export async function withJournalPaused<T>(db: ADb, work: () => Promise<T>): Promise<T> {
  pausesInFlight++;
  await db.run("UPDATE sync_state SET applying = 1, since = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1");
  try { return await work(); }
  finally {
    pausesInFlight--;
    // the outermost pause closes the window; a nested one must not clear it while the outer write is still going
    if (pausesInFlight === 0) await db.run('UPDATE sync_state SET applying = 0, since = NULL WHERE id = 1');
  }
}

/** How many pauses this process is inside right now. A flag up with none in flight belongs to a run that died. */
let pausesInFlight = 0;
export const journalPauses = (): number => pausesInFlight;

/** True when the journal is paused right now, and how long it has been up (null when it is not). */
export async function journalWindow(db: ADb): Promise<{ applying: boolean; since: string | null }> {
  const row = await db.get<{ applying: number; since: string | null }>('SELECT applying, since FROM sync_state WHERE id = 1').catch(() => undefined);
  return { applying: row?.applying === 1, since: row?.since ?? null };
}

/**
 * Rows the other device has said, in its own acknowledgement, that it is holding: it received the change and parked it
 * waiting for a parent row it does not have yet. They are not outstanding work — re-sending them cannot make them
 * apply, and counting them keeps this device's queue from ever reading zero.
 */
export const PEER_HELD_KEY = 'sync_peer_held';

/**
 * How many quick re-sends a row gets before it is only retried on a slow cadence. It is NEVER abandoned: a row that is
 * sent but never acknowledged counts as work in flight on this device and as owed work on the peer, so dropping it shut
 * the reconcile gate on both machines for good — and the reconcile is the only path that names and re-sends a row the
 * other device does not hold.
 */
export const TRAPPED_MAX_TRIES = 3;
/** The per-row attempt counter's settings key prefix, shared by the retry and the gate so "given up on" has one meaning. */
export const TRAPPED_TRIES_PREFIX = 'sync_repair_tries:';

/** Rows that used up their quick attempts: still in the journal, no longer work in flight, never invisible. */
export async function exhaustedRowKeys(db: ADb): Promise<Set<string>> {
  const rows = await db.all<{ key: string; value: string }>(
    "SELECT key, value FROM settings WHERE key LIKE 'sync_repair_tries:%'").catch(() => []);
  const out = new Set<string>();
  for (const row of rows) if (Number(row.value) >= TRAPPED_MAX_TRIES) out.add(row.key.slice(TRAPPED_TRIES_PREFIX.length));
  return out;
}

/**
 * SQL condition on an alias of change_log: true when the peer is holding this row, so it is not this device's work.
 * The held keys arrive as a JSON parameter (peerHeldKeys), so this condition never reads settings itself.
 * COALESCE keeps a change whose row has no uid yet: it must never be dropped by a NULL comparison.
 */
export const heldByPeerSql = (alias = 'c'): string =>
  `COALESCE((SELECT s.tbl || ':' || s.uid FROM sync_uid s WHERE s.tbl = ${alias}.tbl AND s.local_id = ${alias}.row_id), '')
     NOT IN (SELECT value FROM json_each(?))`;

/** The held keys as written by the peer's acknowledgement. */
export async function peerHeldKeys(db: ADb): Promise<string[]> {
  try {
    const raw = (await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', PEER_HELD_KEY))?.value;
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

export async function pendingChanges(db: ADb, limit = 500): Promise<ChangeEntry[]> {
  const rows = await db.all<{ seq: number; at: string; tbl: string; row_id: number; op: ChangeEntry['op']; actor: string | null; doc_id: string | null; row_json: string | null; base_json: string | null; wire_json: string | null; frozen_at: string | null }>(
    `SELECT c.seq, c.at, c.tbl, c.row_id, c.op, c.actor, c.doc_id, c.row_json, c.base_json, c.wire_json, c.frozen_at
       FROM change_log c
      WHERE c.sent_at IS NULL AND c.superseded_at IS NULL AND ${heldByPeerSql('c')}
      ORDER BY c.seq LIMIT ?`, JSON.stringify(await peerHeldKeys(db)), limit);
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
