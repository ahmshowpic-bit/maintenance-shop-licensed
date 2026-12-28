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
  /** stable key for a list: one line per row, so table + row */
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
    const code = displayDeviceCode(row.device_code, (row.code_prefix as string | null) ?? null, (row.code_number as number | null) ?? null);
    const customer = typeof row.customer_id === 'number'
      ? (await db.get<{ name?: string }>('SELECT name FROM customers WHERE id = ?', row.customer_id))?.name : '';
    return customer ? `${customer} — ${code}` : code;
  }
  // Name the person/item behind a movement, so the line reads «دفعة على جهاز: محمد» not just the type.
  const related: Record<string, [string, string]> = {
    repair_payments: ['repairs', 'repair_id'], repair_items: ['items', 'item_id'],
    repair_status_history: ['repairs', 'repair_id'], stock_movements: ['items', 'item_id'],
    supplier_purchases: ['suppliers', 'supplier_id'], supplier_returns: ['suppliers', 'supplier_id'],
    supplier_payments: ['suppliers', 'supplier_id'],
  };
  const rel = related[tbl];
  if (rel && typeof row[rel[1]] === 'number') {
    const label = await labelFor(db, rel[0], row[rel[1]] as number);
    if (label) return label;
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

/** Newest first, one line per row, capped.
 *
 * The journal keeps a separate entry for every change this device made, so a row he edited four times would otherwise
 * fill four lines of the list, and a row that arrived and then went back out would show twice. Both sides are merged
 * and then collapsed to the newest move of each row: this is a list of things that moved, and the line says which way
 * that thing went last. An arrival wins an exact tie, because it is the one thing this device can prove happened here.
 */
export async function recentChanges(db: ADb, limit = RECENT_LIMIT): Promise<RecentChange[]> {
  const rows = await db.all<{ tbl: string; local_id: number; op: 'insert' | 'update'; at: string; direction: 'in' | 'out' }>(
    `SELECT tbl, local_id, op, at, direction FROM (
       SELECT tbl, local_id, op, at, direction,
              ROW_NUMBER() OVER (PARTITION BY tbl, local_id ORDER BY at DESC, direction ASC) AS rn
         FROM (
           SELECT tbl, local_id, op, at, 'in' AS direction FROM sync_recent
           UNION ALL
           SELECT tbl, row_id AS local_id, op, COALESCE(sent_at, at) AS at, 'out' AS direction
             FROM change_log
            -- a seeded row is the first fill of a new device, not a change he made and sent: it must not flood this list
            -- (and it must not relabel a row that ARRIVED from the other device as if it had gone the other way)
            WHERE sent_at IS NOT NULL AND superseded_at IS NULL AND COALESCE(actor, '') <> 'seed'
         )
     )
     WHERE rn = 1
     ORDER BY at DESC LIMIT ?`, limit);
  const out: RecentChange[] = [];
  for (const r of rows) {
    out.push({ key: `${r.tbl}:${r.local_id}`, tbl: r.tbl, label: await labelFor(db, r.tbl, r.local_id), op: r.op, at: r.at, direction: r.direction });
  }
  return out;
}
