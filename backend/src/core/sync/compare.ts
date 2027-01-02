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
import { heldByPeerSql, peerHeldKeys, exhaustedRowKeys } from '../database/changeLog';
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

/**
 * Supplier-money digest: the invoice lines, the payments and the allocations, by what they say — supplier name, item,
 * quantity, cost, moment, amount — never by a row uid or a per-device row number.
 *
 * Same reason as the owing digest: one record can carry two uids (one per device), and a digest over uids then
 * mismatches for ever. This one answers the only question it is asked — do the two devices hold the same supplier
 * money — and it answers it across a bootstrap or a replace as well, because nothing in it is per-installation.
 * Reusing the heartbeat digest field means a trapped supplier change (acknowledged by an older build without landing)
 * still mismatches and triggers the reconcile/recovery path instead of sitting invisible.
 */
export async function supplierDigest(db: ADb): Promise<string> {
  const suppliers = await db.all<{ name: string; deleted_at: string | null }>(
    'SELECT name, deleted_at FROM suppliers').catch(() => []);
  const purchases = await db.all<{ supplier: string; item_name: string; quantity: number; unit_cost: number; total_cost: number; purchased_at: string; deleted_at: string | null }>(
    `SELECT COALESCE(s.name, '') AS supplier, p.item_name AS item_name, p.quantity AS quantity,
            p.unit_cost AS unit_cost, p.total_cost AS total_cost, p.purchased_at AS purchased_at, p.deleted_at AS deleted_at
       FROM supplier_purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id`).catch(() => []);
  const payments = await db.all<{ supplier: string; amount: number; paid_at: string }>(
    `SELECT COALESCE(s.name, '') AS supplier, p.amount AS amount, p.paid_at AS paid_at
       FROM supplier_payments p LEFT JOIN suppliers s ON s.id = p.supplier_id`).catch(() => []);
  const allocations = await db.all<{ supplier: string; payment: string; purchase: string; amount: number }>(
    `SELECT COALESCE(s.name, '') AS supplier,
            COALESCE(pay.amount, 0) || '@' || COALESCE(pay.paid_at, '') AS payment,
            COALESCE(pu.item_name, '') || '@' || COALESCE(pu.total_cost, 0) || '@' || COALESCE(pu.purchased_at, '') AS purchase,
            a.amount AS amount
       FROM supplier_payment_allocations a
       LEFT JOIN supplier_payments pay ON pay.id = a.payment_id
       LEFT JOIN supplier_purchases pu ON pu.id = a.purchase_id
       LEFT JOIN suppliers s ON s.id = COALESCE(pay.supplier_id, pu.supplier_id)`).catch(() => []);
  const lines = [
    ...suppliers.map((r) => `supplier:${r.name}:${r.deleted_at ? 1 : 0}`),
    ...purchases.map((r) => `purchase:${r.supplier}:${r.item_name}:${r.quantity}:${r.unit_cost}:${r.total_cost}:${r.purchased_at}:${r.deleted_at ? 1 : 0}`),
    ...payments.map((r) => `payment:${r.supplier}:${r.amount}:${r.paid_at}`),
    ...allocations.map((r) => `allocation:${r.supplier}:${r.payment}:${r.purchase}:${r.amount}`),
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
  // A row the peer is HOLDING is not outstanding work: it arrived and was parked waiting for a parent that has not
  // arrived. Counting it kept the gate at queue-busy for as long as the parent stayed missing — exactly when the pass
  // is needed most. The row stays in the journal and goes out the moment it is no longer held.
  const held = JSON.stringify(await peerHeldKeys(db));
  const rows = await db.all<{ tbl: string; row_id: number }>(
    `SELECT c.tbl AS tbl, c.row_id AS row_id FROM change_log c
      WHERE c.acked_at IS NULL AND c.superseded_at IS NULL AND ${heldByPeerSql('c')}`, held).catch(() => []);
  // A row that used up its quick re-sends is not work in flight. Counting it kept this gate at queue-busy for ever, and
  // the pass is the only thing that can name it and send it again — so waiting on it stopped the shop healing at all.
  // It stays in the journal, so nothing is lost by letting the pass see it.
  // Only tables the merge can apply are work in flight. `technicians` is journaled by migration 021 but is not in
  // MERGE_ORDER, so the peer skips it on apply and can never acknowledge it: counting it kept this gate shut for ever,
  // and the retry list never looked at it either. The rows stay in the journal; they simply cannot travel.
  const sendable = rows.filter((row) => (MERGE_ORDER as readonly string[]).includes(row.tbl));
  const exhausted = await exhaustedRowKeys(db);
  return sendable.filter((row) => !exhausted.has(`${row.tbl}:${row.row_id}`)).length;
}
