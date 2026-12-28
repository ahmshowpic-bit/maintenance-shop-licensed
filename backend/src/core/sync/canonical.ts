/**
 * What a row MEANS, stated once for the merge, the manifest and the verification.
 *
 * Two devices never share row ids, storage codes or clocks, so "the same record" has to be defined without them:
 * a row's identity is its uid, its references are the uids of the rows they point at, a delete is a boolean (the
 * exact moment is local), and columns a trigger maintains are derived — recomputed on each device from the
 * movements that arrive, never copied and never a disagreement. Everything else is content: the values he typed.
 *
 * The bootstrap manifest carries a digest of exactly this canonical form per table, and the phone recomputes it
 * over its own database after applying the snapshot. Equal digests mean the same records, the same values and the
 * same references — record by record, not totals.
 */
import type { ADb } from '../database/adb';
import { sha256Hex } from './sha256';

export const MERGE_ORDER = [
  'shop_profile',
  'categories', 'device_models', 'items', 'item_compatible_models', 'customers', 'suppliers',
  'repairs', 'repair_items', 'repair_payments', 'repair_status_history',
  'supplier_purchases', 'supplier_returns', 'supplier_payments', 'supplier_payment_allocations',
  'stock_movements', 'capital_transactions', 'profit_transactions',
] as const;
export type MergeTable = (typeof MERGE_ORDER)[number];
export type Row = Record<string, unknown>;

/** Columns a trigger keeps up to date. Never taken from the other device, never content, never a manual edit. */
export const DERIVED: Partial<Record<MergeTable, readonly string[]>> = {
  items: ['quantity', 'usage_count'],
  supplier_purchases: ['paid_amount', 'returned_qty'],
};

/** Columns that record when/where, not what. */
export const NOT_CONTENT = new Set(['created_at', 'updated_at', 'updated_by', 'photo_count']);

/** Columns this device owns: the storage number behind the sticker code is never taken from the other device. */
export const LOCAL_ONLY = new Set(['device_code', 'repair_number']);

/**
 * Financial movements are append-only in sync: they arrive as inserts and are never rewritten or erased by an
 * exchange. A wrong movement is corrected by a reversing movement, which is itself a new row. repair_payments is
 * the one partial case: a payment can be tombstoned (the row stays, totals stop counting it), but its amount,
 * moment and repair can never be edited by sync.
 */
export const LEDGER_TABLES = new Set<MergeTable>([
  'stock_movements', 'capital_transactions', 'profit_transactions',
  'supplier_payments', 'supplier_payment_allocations', 'repair_status_history', 'supplier_returns',
]);
export const TOMBSTONE_ONLY_TABLES = new Set<MergeTable>(['repair_payments']);

/** The polymorphic reference columns: ref_type says which table ref_id points at. */
export const POLYMORPHIC: Record<string, { typeColumn: string; tables: Record<string, string> }> = {
  stock_movements: { typeColumn: 'ref_type', tables: { repair: 'repairs', supplier_purchase: 'supplier_purchases' } },
  capital_transactions: { typeColumn: 'ref_type', tables: { repair: 'repairs', supplier_payment: 'supplier_payments', stock_movement: 'stock_movements', profit_transaction: 'profit_transactions' } },
  profit_transactions: { typeColumn: 'ref_type', tables: { repair: 'repairs', capital_transaction: 'capital_transactions' } },
};

const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;

export async function foreignKeys(db: ADb, tbl: string): Promise<Array<{ column: string; target: string }>> {
  const rows = await db.all<{ table: string; from: string }>(`PRAGMA foreign_key_list(${quote(tbl)})`);
  return rows.map((r) => ({ column: r.from, target: r.table }));
}

export async function columnsOf(db: ADb, tbl: string): Promise<Set<string>> {
  const rows = await db.all<{ name: string }>(`PRAGMA table_info(${quote(tbl)})`);
  return new Set(rows.map((r) => r.name));
}

/** Is this column part of what the row says (as opposed to when it was written, where it is stored, or a derived sum)? */
export function isContentColumn(tbl: string, column: string): boolean {
  if (column === 'id' || column === 'deleted_at') return false;
  if (NOT_CONTENT.has(column) || LOCAL_ONLY.has(column)) return false;
  if (DERIVED[tbl as MergeTable]?.includes(column)) return false;
  if (column.startsWith('__')) return false;
  return true;
}

/** Value equality the way the merge has always judged it: null and '' are the same absence, numbers compare as text. */
export const sameValue = (a: unknown, b: unknown): boolean => String(a ?? '') === String(b ?? '');

const norm = (v: unknown): unknown => (v === undefined ? null : v);

/**
 * One row in canonical form. `refUid(column)` returns the uid of the row a reference points at (or null when the
 * reference is empty/unresolvable); reference columns are replaced by that uid so the form is device-independent.
 */
export function canonicalRow(
  tbl: string,
  uid: string,
  row: Row,
  refUid: (column: string) => string | null,
  fkColumns: ReadonlySet<string>,
): Row {
  const out: Row = { uid, deleted: row.deleted_at !== null && row.deleted_at !== undefined && row.deleted_at !== '' ? 1 : 0 };
  for (const key of Object.keys(row).sort()) {
    if (!isContentColumn(tbl, key)) continue;
    out[key] = fkColumns.has(key) || (key === 'ref_id' && POLYMORPHIC[tbl])
      ? (row[key] === null || row[key] === undefined ? null : refUid(key))
      : norm(row[key]);
  }
  return out;
}

export interface TableDigest { count: number; digest: string; derivedDigest: string }

/** Digest of canonical rows: sorted by uid, one JSON line each. Order of arrival cannot change it. */
export function digestCanonical(rows: Row[]): string {
  const lines = rows.map((r) => JSON.stringify(r)).sort();
  return sha256Hex(lines.join('\n'));
}

/** Every row of one table in canonical form, read from this device's database. */
export async function canonicalTable(db: ADb, tbl: MergeTable, sharedUidOf?: Map<string, string>): Promise<{ rows: Row[]; derived: Row[] }> {
  const fks = await foreignKeys(db, tbl);
  const fkColumns = new Set(fks.map((f) => f.column));
  // digestDatabase passes one shared map: reloading every uid per table (17x the whole
  // shop) was a visible slice of the minutes-long verify on the phone.
  const uidOf = sharedUidOf ?? new Map<string, string>();
  if (!sharedUidOf) {
    for (const u of await db.all<{ tbl: string; local_id: number; uid: string }>('SELECT tbl, local_id, uid FROM sync_uid')) {
      uidOf.set(`${u.tbl}:${u.local_id}`, u.uid);
    }
  }
  const rows: Row[] = [];
  const derived: Row[] = [];
  for (const row of await db.all<Row>(`SELECT * FROM ${quote(tbl)}`)) {
    const uid = uidOf.get(`${tbl}:${Number(row.id)}`) ?? `missing:${tbl}:${String(row.id)}`;
    const refUid = (column: string): string | null => {
      const value = row[column];
      if (value === null || value === undefined) return null;
      let target: string | undefined;
      if (column === 'ref_id' && POLYMORPHIC[tbl]) target = POLYMORPHIC[tbl]!.tables[String(row[POLYMORPHIC[tbl]!.typeColumn] ?? '')];
      else target = fks.find((f) => f.column === column)?.target;
      if (!target) return `unresolvable:${String(value)}`;
      return uidOf.get(`${target}:${Number(value)}`) ?? `missing:${target}:${String(value)}`;
    };
    rows.push(canonicalRow(tbl, uid, row, refUid, fkColumns));
    const dcols = DERIVED[tbl];
    if (dcols?.length) {
      const d: Row = { uid };
      for (const c of dcols) d[c] = norm(row[c]);
      derived.push(d);
    }
  }
  return { rows, derived };
}

/** Per-table count + digest + derived digest over this device's whole synced state. The manifest's shape. */
export async function digestDatabase(db: ADb): Promise<Record<string, TableDigest>> {
  const out: Record<string, TableDigest> = {};
  const uidOf = new Map<string, string>();
  for (const u of await db.all<{ tbl: string; local_id: number; uid: string }>('SELECT tbl, local_id, uid FROM sync_uid')) {
    uidOf.set(`${u.tbl}:${u.local_id}`, u.uid);
  }
  for (const tbl of MERGE_ORDER) {
    const { rows, derived } = await canonicalTable(db, tbl, uidOf);
    out[tbl] = { count: rows.length, digest: digestCanonical(rows), derivedDigest: digestCanonical(derived) };
  }
  return out;
}

/** One digest for the whole shop, for before/after comparisons (old-installation fencing proof). */
export async function shopDigest(db: ADb): Promise<string> {
  const tables = await digestDatabase(db);
  return sha256Hex(MERGE_ORDER.map((t) => `${t}:${tables[t]!.count}:${tables[t]!.digest}:${tables[t]!.derivedDigest}`).join('\n'));
}

/**
 * Every reference in every synced table points at a row that exists here. Returns the first few failures in words;
 * empty means references verify.
 */
export async function referenceFailures(db: ADb, limit = 20): Promise<string[]> {
  const failures: string[] = [];
  const exists = new Map<string, Set<number>>();
  for (const tbl of MERGE_ORDER) {
    exists.set(tbl, new Set((await db.all<{ id: number }>(`SELECT id FROM ${quote(tbl)}`)).map((r) => r.id)));
  }
  for (const tbl of MERGE_ORDER) {
    const fks = await foreignKeys(db, tbl);
    const poly = POLYMORPHIC[tbl];
    for (const row of await db.all<Row>(`SELECT * FROM ${quote(tbl)}`)) {
      for (const fk of fks) {
        const v = row[fk.column];
        if (v === null || v === undefined) continue;
        if (!exists.get(fk.target)?.has(Number(v))) failures.push(`${tbl}#${String(row.id)}.${fk.column} -> missing ${fk.target}#${String(v)}`);
      }
      if (poly && row.ref_id !== null && row.ref_id !== undefined) {
        const target = poly.tables[String(row[poly.typeColumn] ?? '')];
        if (target && !exists.get(target)?.has(Number(row.ref_id))) {
          failures.push(`${tbl}#${String(row.id)}.ref_id -> missing ${target}#${String(row.ref_id)}`);
        }
      }
      if (failures.length >= limit) return failures;
    }
  }
  return failures;
}
