/**
 * The two devices, side by side.
 *
 * He looked at his phone and at his computer and read two different sets of money. Nothing on either screen could tell him
 * which table was short, so the only way to find out was to guess. This answers it: for every table the exchange carries, how
 * many rows this device holds, plus the five numbers the home screen shows for the month — the same five, computed by the same
 * service, so the comparison cannot itself disagree with the card.
 *
 * It compares this device with nothing: the numbers are this device's. Two screenshots, or two rows of the same table on the
 * two apps, are what makes a difference visible.
 */
import type { ADb } from '../database/adb';
import { LEDGER_IDENTITY, MERGE_ORDER } from './merge';
import { sha256Hex } from './sha256';

export interface CompareMoney {
  /** profit of the shown month, as the home screen shows it */
  profit: number;
  /** the drawer balance right now */
  drawer: number;
  /** value of what is on the shelves */
  stockValue: number;
  /** what customers still owe */
  customerRemaining: number;
  /** what the shop still owes suppliers */
  supplierDue: number;
}

export interface CompareTable {
  tbl: string; rows: number; deleted: number;
  /** groups of rows that say the same thing more than once — the shape a re-applied echo leaves behind */
  duplicates: number;
}

export type ComparePayload = DeviceCompare;

export interface DeviceCompare {
  device: string;
  at: string;
  month: string;
  money: CompareMoney;
  tables: CompareTable[];
  queue: { pending: number; conflicts: number; notices: number; dropped: number; rejected: number; waiting?: number };
  owing?: OwingCustomer[];
}

/** Every table the exchange carries, with how many rows this device holds and how many of them are tombstones. */
export async function tableCounts(db: ADb): Promise<CompareTable[]> {
  const out: CompareTable[] = [];
  for (const tbl of MERGE_ORDER) {
    const hasDeleted = (await db.all<{ name: string }>(`PRAGMA table_info(${JSON.stringify(tbl)})`)).some((c) => c.name === 'deleted_at');
    const rows = (await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${JSON.stringify(tbl)}`))?.n ?? 0;
    const deleted = hasDeleted
      ? (await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${JSON.stringify(tbl)} WHERE deleted_at IS NOT NULL`))?.n ?? 0
      : 0;
    out.push({ tbl, rows, deleted, duplicates: await duplicateGroups(db, tbl) });
  }
  return out;
}

/**
 * How many groups of rows say the same thing more than once.
 *
 * This is the difference between «a row never arrived» and «a row arrived twice», and those need opposite fixes: a missing row
 * is a queue or cursor problem, a doubled row is an apply that failed to recognise what it already had. The identity columns
 * are the same ones the merge uses to recognise a row it already holds; for stock movements, which deliberately have none
 * (two identical withdrawals are two real operations), the probe is the physical facts plus the moment they were recorded.
 */
const DUPLICATE_PROBE: Partial<Record<string, readonly string[]>> = {
  stock_movements: ['item_id', 'change_qty', 'reason', 'ref_type', 'ref_id', 'created_at'],
};

export async function duplicateGroups(db: ADb, tbl: string): Promise<number> {
  const cols: readonly string[] | undefined = LEDGER_IDENTITY[tbl as keyof typeof LEDGER_IDENTITY] ?? DUPLICATE_PROBE[tbl];
  if (!cols) return 0;
  const row = await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${JSON.stringify(tbl)}
       GROUP BY ${cols.map((c: string) => JSON.stringify(c)).join(', ')} HAVING COUNT(*) > 1)`);
  return row?.n ?? 0;
}

/** One customer who still owes, record-level: the compare screen names him so an extra owing row is visible, not guessed. */
export interface OwingCustomer { uid: string | null; name: string; repairs: number; billed: number; paid: number; owed: number }

/**
 * Every live customer with money still owed, computed exactly as the customers
 * page computes it (live repairs, live payments, per-repair floor at zero).
 * The sync uid rides along so the same customer can be matched across devices
 * even though local ids differ; a row without a uid never left this device.
 */
export async function owingCustomers(db: ADb): Promise<OwingCustomer[]> {
  return db.all<OwingCustomer>(`
    WITH pay AS (SELECT repair_id, SUM(amount) AS paid FROM repair_payments WHERE deleted_at IS NULL GROUP BY repair_id),
    fin AS (SELECT r.customer_id, COUNT(*) AS repairs, SUM(r.total) AS billed,
                   SUM(COALESCE(p.paid, 0)) AS paid, SUM(MAX(r.total - COALESCE(p.paid, 0), 0)) AS owed
            FROM repairs r LEFT JOIN pay p ON p.repair_id = r.id
            WHERE r.deleted_at IS NULL GROUP BY r.customer_id)
    SELECT (SELECT u.uid FROM sync_uid u WHERE u.tbl = 'customers' AND u.local_id = c.id) AS uid,
           c.name AS name, f.repairs AS repairs, f.billed AS billed, f.paid AS paid, f.owed AS owed
    FROM customers c JOIN fin f ON f.customer_id = c.id
    WHERE c.deleted_at IS NULL AND f.owed > 0
    ORDER BY f.owed DESC, c.name`);
}

/** Device-independent digest of who owes what: uid (or name when never synced), owed, repair count. */
export function owingDigest(rows: OwingCustomer[]): string {
  const lines = rows.map((r) => `${r.uid ?? `name:${r.name}`}:${r.owed}:${r.repairs}`).sort();
  return sha256Hex(lines.join('\n'));
}

/** Exact supplier-money digest: row uids + amounts + allocation references.
 *  Reusing the heartbeat digest field means a trapped supplier change (acked
 *  by an older build without landing) still mismatches and triggers the
 *  reconcile/recovery path instead of sitting invisible beside matching
 *  customer-owing lists. */
export async function supplierDigest(db: ADb): Promise<string> {
  const purchases = await db.all<{ uid: string | null; supplier_uid: string | null; total_cost: number; deleted_at: string | null }>(
    `SELECT (SELECT u.uid FROM sync_uid u WHERE u.tbl='supplier_purchases' AND u.local_id=p.id) AS uid,
            (SELECT u.uid FROM sync_uid u WHERE u.tbl='suppliers' AND u.local_id=p.supplier_id) AS supplier_uid,
            p.total_cost AS total_cost, p.deleted_at AS deleted_at FROM supplier_purchases p`).catch(() => []);
  const payments = await db.all<{ uid: string | null; supplier_uid: string | null; amount: number; paid_at: string }>(
    `SELECT (SELECT u.uid FROM sync_uid u WHERE u.tbl='supplier_payments' AND u.local_id=p.id) AS uid,
            (SELECT u.uid FROM sync_uid u WHERE u.tbl='suppliers' AND u.local_id=p.supplier_id) AS supplier_uid,
            p.amount AS amount, p.paid_at AS paid_at FROM supplier_payments p`).catch(() => []);
  const allocations = await db.all<{ uid: string | null; payment_uid: string | null; purchase_uid: string | null; amount: number }>(
    `SELECT (SELECT u.uid FROM sync_uid u WHERE u.tbl='supplier_payment_allocations' AND u.local_id=a.id) AS uid,
            (SELECT u.uid FROM sync_uid u WHERE u.tbl='supplier_payments' AND u.local_id=a.payment_id) AS payment_uid,
            (SELECT u.uid FROM sync_uid u WHERE u.tbl='supplier_purchases' AND u.local_id=a.purchase_id) AS purchase_uid,
            a.amount AS amount FROM supplier_payment_allocations a`).catch(() => []);
  const lines = [
    ...purchases.map((r) => `purchase:${r.uid ?? ''}:${r.supplier_uid ?? ''}:${r.total_cost}:${r.deleted_at ? 1 : 0}`),
    ...payments.map((r) => `payment:${r.uid ?? ''}:${r.supplier_uid ?? ''}:${r.amount}:${r.paid_at}`),
    ...allocations.map((r) => `allocation:${r.uid ?? ''}:${r.payment_uid ?? ''}:${r.purchase_uid ?? ''}:${r.amount}`),
  ].sort();
  return sha256Hex(lines.join('\n'));
}
export async function syncDigest(db: ADb): Promise<string> {
  return sha256Hex(`${owingDigest(await owingCustomers(db))}\n${await supplierDigest(db)}`);
}

/** Settings keys carrying the peer heartbeat's owing digest (see reconcile.ts). */
export const PEER_OWING_KEYS = {
  digest: 'sync_peer_owing_digest', count: 'sync_peer_owing_count',
  total: 'sync_peer_owing_total', pending: 'sync_peer_pending',
} as const;

/** Local changes not yet acknowledged as applied by the peer: a reconcile snapshot must never overtake them. */
export async function ownPendingCount(db: ADb): Promise<number> {
  return ((await db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL').catch(() => null))?.n ?? 0);
}
