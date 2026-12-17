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
