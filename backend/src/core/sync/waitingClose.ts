import type { ADb } from '../database/adb';
import { txFor } from '../database/adb';

export interface WaitingCloseCandidate { id: number; tbl: string; remoteId: number; row: string }
export interface WaitingCloseResult { candidates: number; closed: number; openCandidates: number; resolvedCandidates: number; openInScope: number; openAll: number }

const CLOSE_ONCE_KEY = 'sync_waiting_close_v1_complete';
const TARGET_TABLES = new Set(['capital_transactions', 'profit_transactions', 'repair_payments', 'stock_movements']);
const integer = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
};
const text = (value: unknown): string | null => typeof value === 'string' && value.length ? value : null;
const tupleKey = (values: unknown[]): string => JSON.stringify(values);

/** Capture only the four approved ledger queues before the peer exchange begins. */
export async function captureWaitingCloseCandidates(db: ADb): Promise<WaitingCloseCandidate[]> {
  return db.all<WaitingCloseCandidate>(
    `SELECT id, tbl, remote_id AS remoteId, row FROM sync_waiting
      WHERE closed_at IS NULL AND tbl IN ('capital_transactions','profit_transactions','repair_payments','stock_movements')
      ORDER BY id`);
}

/**
 * Close only rows captured before this exchange whose exact identity tuple has a one-to-one local counterpart.
 * The operation is run once, after a successful verified PC-to-phone drain, and never changes the saved row JSON.
 */
export async function closeAlreadyPresentWaiting(db: ADb, candidates: WaitingCloseCandidate[]): Promise<WaitingCloseResult> {
  return txFor(db).run(async () => {
    const done = await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', CLOSE_ONCE_KEY);
    if (done) {
      const openInScope = Number((await db.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM sync_waiting WHERE closed_at IS NULL
          AND tbl IN ('capital_transactions','profit_transactions','repair_payments','stock_movements')`))?.n ?? 0);
      const openAll = Number((await db.get<{ n: number }>(
        'SELECT COUNT(*) AS n FROM sync_waiting WHERE closed_at IS NULL'))?.n ?? 0);
      return { candidates: 0, closed: 0, openCandidates: 0, resolvedCandidates: 0, openInScope, openAll };
    }

    const localCounts = new Map<string, number>();
    const addLocal = (tbl: string, key: string | null): void => {
      if (key) localCounts.set(`${tbl}:${key}`, (localCounts.get(`${tbl}:${key}`) ?? 0) + 1);
    };
    for (const row of await db.all<{ amount: number; kind: string; created_at: string }>(
      'SELECT amount, kind, created_at FROM capital_transactions')) {
      const amount = integer(row.amount);
      if (amount !== null && row.kind && row.created_at) addLocal('capital_transactions', tupleKey([amount, row.kind, row.created_at]));
    }
    for (const row of await db.all<{ amount: number; kind: string; created_at: string }>(
      'SELECT amount, kind, created_at FROM profit_transactions')) {
      const amount = integer(row.amount);
      if (amount !== null && row.kind && row.created_at) addLocal('profit_transactions', tupleKey([amount, row.kind, row.created_at]));
    }
    for (const row of await db.all<{ repair_uid: string | null; amount: number; paid_at: string; deleted_at: string | null }>(
      `SELECT u.uid AS repair_uid, p.amount, p.paid_at, p.deleted_at
         FROM repair_payments p JOIN sync_uid u ON u.tbl = 'repairs' AND u.local_id = p.repair_id`)) {
      const amount = integer(row.amount);
      if (row.repair_uid && amount !== null && row.paid_at) {
        addLocal('repair_payments', tupleKey([row.repair_uid, amount, row.paid_at, row.deleted_at ?? null]));
      }
    }
    for (const row of await db.all<{ item_uid: string | null; change_qty: number; reason: string; created_at: string }>(
      `SELECT u.uid AS item_uid, m.change_qty, m.reason, m.created_at
         FROM stock_movements m JOIN sync_uid u ON u.tbl = 'items' AND u.local_id = m.item_id`)) {
      const quantity = integer(row.change_qty);
      if (row.item_uid && quantity !== null && row.reason && row.created_at) {
        addLocal('stock_movements', tupleKey([row.item_uid, quantity, row.reason, row.created_at]));
      }
    }

    const toClose: number[] = [];
    for (const candidate of candidates) {
      if (!TARGET_TABLES.has(candidate.tbl)) continue;
      const current = await db.get<{ row: string; closed_at: string | null }>(
        'SELECT row, closed_at FROM sync_waiting WHERE id = ?', candidate.id);
      // Ignore rows consumed, changed, closed, or replaced while the exchange was in flight.
      if (!current || current.closed_at !== null || current.row !== candidate.row) continue;
      let row: Record<string, unknown>;
      try { row = JSON.parse(candidate.row) as Record<string, unknown>; } catch { continue; }
      const refs = row.__refs && typeof row.__refs === 'object' ? row.__refs as Record<string, unknown> : {};
      let key: string | null = null;
      if (candidate.tbl === 'capital_transactions' || candidate.tbl === 'profit_transactions') {
        const amount = integer(row.amount);
        const kind = text(row.kind);
        const createdAt = text(row.created_at);
        if (amount !== null && kind && createdAt) key = tupleKey([amount, kind, createdAt]);
      } else if (candidate.tbl === 'repair_payments') {
        const repairUid = text(refs.repair_id);
        const amount = integer(row.amount);
        const paidAt = text(row.paid_at);
        const deletedAt = row.deleted_at === null || row.deleted_at === undefined || row.deleted_at === '' ? null : text(row.deleted_at);
        if (repairUid && amount !== null && paidAt && (row.deleted_at === null || row.deleted_at === undefined || row.deleted_at === '' || deletedAt)) {
          key = tupleKey([repairUid, amount, paidAt, deletedAt]);
        }
      } else if (candidate.tbl === 'stock_movements') {
        const itemUid = text(refs.item_id);
        const quantity = integer(row.change_qty);
        const reason = text(row.reason);
        const createdAt = text(row.created_at);
        if (itemUid && quantity !== null && reason && createdAt) key = tupleKey([itemUid, quantity, reason, createdAt]);
      }
      if (!key) continue;
      const countKey = `${candidate.tbl}:${key}`;
      const remaining = localCounts.get(countKey) ?? 0;
      if (remaining < 1) continue;
      localCounts.set(countKey, remaining - 1);
      toClose.push(candidate.id);
    }

    let closed = 0;
    const now = new Date().toISOString();
    for (const id of toClose) {
      const result = await db.run(
        "UPDATE sync_waiting SET closed_at = ?, closed_reason = 'already-present' WHERE id = ? AND closed_at IS NULL",
        now, id);
      closed += result.changes;
    }
    await db.run(`INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`, CLOSE_ONCE_KEY, now);
    const openIds = new Set((await db.all<{ id: number }>(
      'SELECT id FROM sync_waiting WHERE closed_at IS NULL')).map((row) => Number(row.id)));
    const openCandidates = candidates.reduce((n, row) => n + (openIds.has(row.id) ? 1 : 0), 0);
    const openInScope = Number((await db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM sync_waiting WHERE closed_at IS NULL
        AND tbl IN ('capital_transactions','profit_transactions','repair_payments','stock_movements')`))?.n ?? 0);
    const openAll = Number((await db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM sync_waiting WHERE closed_at IS NULL'))?.n ?? 0);
    return { candidates: candidates.length, closed, openCandidates, resolvedCandidates: Math.max(0, candidates.length - closed - openCandidates), openInScope, openAll };
  });
}
