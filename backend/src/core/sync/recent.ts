/**
 * What moved between the two devices lately, for the settings screen.
 *
 * Two sources, one list: the change journal says what THIS device changed and when the other device confirmed it
 * (`sent_at`), and `sync_recent` (migration 035) says what arrived from the other device. Neither is an audit trail;
 * both are capped and pruned, because the screen answers "is sync working?" and not "what happened in March".
 */
import type { ADb } from '../database/adb';
import { displayDeviceCode } from '../../../../shared/deviceCode';

export interface RecentChange {
  /** stable key for a list: direction + table + row */
  key: string;
  tbl: string;
  /** the row in his words: «جهاز في الإصلاح: DV-0001», «عميل: محمد» */
  label: string;
  op: 'insert' | 'update';
  at: string;
  /** in = it arrived here from the other device, out = it left here and the other device confirmed it */
  direction: 'in' | 'out';
}

/** Kept for this many days, and never more than this many rows on the screen. */
export const RECENT_DAYS = 14;
export const RECENT_LIMIT = 30;

const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;

/** The row in his words, using the value this device holds now. Missing rows fall back to the table alone. */
export async function labelFor(db: ADb, tbl: string, localId: number): Promise<string> {
  let row: Record<string, unknown> | null = null;
  try { row = (await db.get<Record<string, unknown>>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, localId)) ?? null; } catch { row = null; }
  if (!row) return '';
  if (tbl === 'repairs' && typeof row.device_code === 'string') {
    return displayDeviceCode(row.device_code, (row.code_prefix as string | null) ?? null, (row.code_number as number | null) ?? null);
  }
  for (const k of ['name', 'device_model', 'code']) {
    const v = row[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

/** Called by the merge for every row it writes from the other device. Cheap, and inside the same transaction. */
export async function noteRecent(db: ADb, tbl: string, localId: number, op: 'insert' | 'update'): Promise<void> {
  await db.run(
    `INSERT INTO sync_recent (tbl, local_id, op, at) VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
     ON CONFLICT(tbl, local_id) DO UPDATE SET op = excluded.op, at = excluded.at`,
    tbl, localId, op);
}

/** Housekeeping: the list is a window on the last couple of weeks, not a growing file. */
export async function pruneRecent(db: ADb, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - RECENT_DAYS * 86_400_000).toISOString();
  return (await db.run('DELETE FROM sync_recent WHERE at < ?', cutoff)).changes;
}

/** Newest first, both directions, capped. */
export async function recentChanges(db: ADb, limit = RECENT_LIMIT): Promise<RecentChange[]> {
  const rows = await db.all<{ tbl: string; local_id: number; op: 'insert' | 'update'; at: string; direction: 'in' | 'out' }>(
    `SELECT tbl, local_id, op, at, direction FROM (
       SELECT tbl, local_id, op, at, 'in' AS direction FROM sync_recent
       UNION ALL
       SELECT tbl, row_id AS local_id, op, COALESCE(sent_at, at) AS at, 'out' AS direction
         FROM change_log WHERE sent_at IS NOT NULL AND superseded_at IS NULL
     )
     ORDER BY at DESC LIMIT ?`, limit);
  const out: RecentChange[] = [];
  for (const r of rows) {
    // a row that arrived and was then sent back would otherwise show twice for the same moment; the newer one wins
    out.push({ key: `${r.direction}:${r.tbl}:${r.local_id}`, tbl: r.tbl, label: await labelFor(db, r.tbl, r.local_id), op: r.op, at: r.at, direction: r.direction });
  }
  return out;
}
