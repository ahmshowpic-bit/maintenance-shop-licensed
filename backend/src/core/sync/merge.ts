/**
 * Applying another device's rows into this database.
 *
 * The rule that shapes everything here: the two devices never share row ids. A row that arrives from the other device
 * gets a NEW id in this database, and every reference to it (declared foreign keys, and the polymorphic ref_id pairs in
 * the three ledger tables) is rewritten to the new id. `id_map` remembers the translation, so the same remote row is
 * recognised next time instead of being inserted twice.
 *
 * Nothing is applied while this device changed the same row since the last sync: those rows come back as conflicts for
 * the owner to choose between. Everything else goes in, in one transaction, with the change journal paused so the
 * incoming rows never bounce back as local changes.
 */
import type { ADb } from '../database/adb';
import { txFor } from '../database/adb';
import { rejectionDetail, deviceWord, rowLabel } from './syncWords';
import { withJournalPaused } from '../database/changeLog';
import { noteRecent } from './recent';

/** Parents before children: a row's references are translated through the map, so the target must be there first. */
export const MERGE_ORDER = [
  'shop_profile',
  'categories', 'device_models', 'items', 'item_compatible_models', 'customers', 'suppliers',
  'repairs', 'repair_items', 'repair_payments', 'repair_status_history',
  'supplier_purchases', 'supplier_payments', 'supplier_payment_allocations',
  'stock_movements', 'capital_transactions', 'profit_transactions',
] as const;
export type MergeTable = (typeof MERGE_ORDER)[number];

// technicians is deliberately NOT merged: the row carries the PIN hash (a credential), no merged table references it,
// and the phone build has no staff logins at all. Staff names are reference data, not shop data worth a hash in transit.

/**
 * Reference rows that exist on BOTH devices by construction (the migrations seed the same categories and device models
 * in the same order). They are matched by name instead of being inserted a second time; a row that differs is reported
 * as a conflict, never silently replaced.
 */
const NATURAL_KEY: Partial<Record<MergeTable, string>> = { categories: 'name', device_models: 'name', repairs: 'device_code' };

/**
 * Tables that hold exactly ONE row on every device (the shop's own details). Two devices do not "each have a row": they have
 * the same row, so it is matched by its fixed id and settled by the newer timestamp instead of being asked about. Settings
 * are not a disagreement — the last one who saved wins, which is what he expects from a settings screen.
 */
const SINGLETON: Partial<Record<MergeTable, number>> = { shop_profile: 1 };

/**
 * Columns a trigger keeps up to date. They are never taken from the other device: its own movements arrive as rows and
 * the local triggers recompute the value, so copying it too would count the same stock twice.
 */
const DERIVED: Partial<Record<MergeTable, readonly string[]>> = {
  items: ['quantity', 'usage_count'],
  // supplier_purchases.paid_amount is a cached sum the allocation trigger maintains. Taking the sender's value and then
  // letting the trigger add the same allocations again doubled it, and the CHECK (paid_amount <= total_cost) then refused
  // the allocation rows themselves — the phone showed the right-looking number and had no allocations at all. So it is
  // derived here exactly as items.quantity is: the local trigger owns it, from the allocation rows that really arrive.
  supplier_purchases: ['paid_amount'],
};

/**
 * Ledger rows are events, not values: the same event entered on both devices must count once. A row whose identity
 * columns (with ids already translated) match a row that is already here is therefore mapped onto it instead of being
 * inserted a second time. Only an EXACT match dedupes; two payments of the same amount on different minutes stay two
 * payments, because that is what the shop actually did.
 */
export const LEDGER_IDENTITY: Partial<Record<MergeTable, readonly string[]>> = {
  repair_payments: ['repair_id', 'amount', 'paid_at'],
  supplier_payments: ['supplier_id', 'amount', 'paid_at'],
  supplier_payment_allocations: ['payment_id', 'purchase_id', 'amount'],
  // stock_movements is NOT here on purpose: his rule is that no operation is ever applied twice and that the identity of a
  // movement must not depend on either clock. Two identical withdrawals on two devices are two real operations, and a
  // re-sent movement is recognised by its own uid (sync_uid), which never changes — so it is never applied twice.
  capital_transactions: ['amount', 'kind', 'ref_type', 'ref_id', 'created_at'],
  profit_transactions: ['amount', 'kind', 'ref_type', 'ref_id', 'created_at'],
  repair_status_history: ['repair_id', 'to_status', 'changed_at'],
};

/** The polymorphic reference columns: ref_type says which table ref_id points at. */
export const POLYMORPHIC: Record<string, { typeColumn: string; tables: Record<string, string> }> = {
  stock_movements: { typeColumn: 'ref_type', tables: { repair: 'repairs', supplier_purchase: 'supplier_purchases' } },
  capital_transactions: { typeColumn: 'ref_type', tables: { repair: 'repairs', supplier_payment: 'supplier_payments', stock_movement: 'stock_movements', profit_transaction: 'profit_transactions' } },
  profit_transactions: { typeColumn: 'ref_type', tables: { repair: 'repairs', capital_transaction: 'capital_transactions' } },
};

export type Row = Record<string, unknown>;
export interface MergeBundle { from: string; rows: Partial<Record<MergeTable, Row[]>> }
export interface MergeConflict { tbl: MergeTable; remoteId: number; localId: number; reason: 'changed-here' | 'missing-reference' | 'rejected'; column?: string }
export interface MergeResult { inserted: Record<string, number>; updated: Record<string, number>; deduped: Record<string, number>; unchanged: number; conflicts: MergeConflict[]; skipped: Array<{ tbl: string; remoteId: number; why: string }>; deferred: Array<{ tbl: string; remoteId: number; parent: string }>; waiting?: Array<{ tbl: string; remoteId: number; column?: string }>; rejected?: Array<{ tbl: string; remoteId: number; why: string }> }

/** A row the database itself refused. Not a disagreement between the devices: the row cannot exist here as it stands. */
/**
 * Is this the database refusing ONE row, or the whole apply failing?
 *
 * SQLite's own constraint texts are the first family. The second is our own triggers: they abort with a coded message such as
 * 'PROFIT_OVERDRAW: amount exceeds profit balance', which matches none of SQLite's texts — so a single legitimate withdrawal,
 * refused on a device whose profit balance does not cover it yet, used to rethrow and kill the entire exchange. It is one row:
 * it is held, shown with the reason, and retried after the rows that fund it arrive (retryRejected).
 */
/** Failures that mean the database itself is unusable, not that one row was refused: those must stop the exchange. */
export const isConnectionFailure = (e: unknown): boolean => {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^SQLITE_(IOERR|CORRUPT|FULL|NOMEM|BUSY|LOCKED|PROTOCOL|INTERRUPT|NOTADB|CANTOPEN|READONLY)/.test(code);
};

export const isRowRejection = (e: unknown): boolean => {
  const message = e instanceof Error ? e.message : String(e);
  // SQLite tags every refusal with a code, and a statement here is always one row: whatever the database refused, it
  // refused one row of the bundle. Matching the code catches the refusals whose TEXT has none of the words below —
  // a STRICT type mismatch ('cannot store TEXT value in INTEGER column'), and our own triggers that abort with a plain
  // message such as 'delivered_at is immutable once set' (004_devices.sql). Those used to rethrow, which killed the
  // whole exchange and showed on his card as «خطأ داخلي في قاعدة البيانات» instead of one row he can see and answer.
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT')) return true;
  if (/unique constraint failed|check constraint failed|not null constraint failed|foreign key constraint failed/i.test(message)) return true;
  if (/cannot store .* value in .* column|datatype mismatch/i.test(message)) return true;
  // our own coded trigger refusals: 'CODE: what happened' (PROFIT_OVERDRAW, and any future code in the same shape)
  return /^[A-Z][A-Z_]{3,}: /.test(message.trim());
};

const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;

/** Columns that record when/where, not what: two devices seeded from the same migration differ only in these. */
// `photo_count` travels like any other column, but it is never a disagreement: the phone is the only device that can have the
// photos, so a difference in the number is never something for him to choose between.
const NOT_CONTENT = new Set(['created_at', 'updated_at', 'updated_by', 'photo_count']);

/** Columns this device owns: when the row was written here, and the storage number behind the sticker code. */
const LOCAL_ONLY = new Set(['created_at', 'updated_at', 'updated_by', 'device_code', 'repair_number', 'deleted_at']);

/**
 * The columns the card would actually show as a disagreement: what the row says, not when it was written or by whom.
 * A question is only worth his attention when this is non-empty — two devices that both touched a row without changing
 * anything he can see must not produce one, or he is asked to choose between two identical values.
 */
export const visibleDifference = (a: Row, b: Row): string[] =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => k !== 'id' && !NOT_CONTENT.has(k) && !LOCAL_ONLY.has(k))
    .sort()
    .filter((k) => String(a[k] ?? '') !== String(b[k] ?? ''));

/** Do two rows say the same thing (ignoring when they were written)? */
export const sameContent = (x: Row, y: Row): boolean => {
  const keys = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => !NOT_CONTENT.has(k)).sort();
  return keys.every((k) => String(x[k] ?? '') === String(y[k] ?? ''));
};

/** The agreed version of a row, by column, read back from the snapshot this device keeps for it. */
export const agreedValues = (snapshot: string): Record<string, unknown> => {
  try {
    const pairs = JSON.parse(snapshot) as Array<[string, unknown]>;
    return Object.fromEntries(pairs);
  } catch { return {}; }
};

/** A row's content, order-independent, for "has this device changed it since the last apply?". */
export const snapshotOf = (row: Row): string =>
  JSON.stringify(Object.keys(row).sort().filter((k) => k !== 'snapshot').map((k) => [k, row[k] ?? null]));

export async function foreignKeys(db: ADb, tbl: string): Promise<Array<{ column: string; target: string }>> {
  const rows = await db.all<{ table: string; from: string }>(`PRAGMA foreign_key_list(${quote(tbl)})`);
  return rows.map((r) => ({ column: r.from, target: r.table }));
}

async function columnsOf(db: ADb, tbl: string): Promise<Set<string>> {
  const rows = await db.all<{ name: string }>(`PRAGMA table_info(${quote(tbl)})`);
  return new Set(rows.map((r) => r.name));
}

/**
 * Files a row that both devices changed, so the owner decides. One question per row: re-applying refreshes it, and a NEW
 * disagreement after he already decided reopens it (his old answer was about the old values).
 */
/**
 * A row the database refused is filed like a question, with the sentence he reads: which row, from which device, why.
 * It is never dropped: the values are kept exactly as they arrived, so answering it later applies it.
 */
export async function holdRejected(db: ADb, a: { tbl: MergeTable; remoteId: number; peer?: string | null; row: Row; message: string }): Promise<string> {
  const detail = rejectionDetail({ tbl: a.tbl, peer: a.peer ?? null, row: a.row, message: a.message });
  await db.run(
    `INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, peer, detail, local_row, remote_row)
     VALUES (?, ?, 0, 'rejected', ?, ?, NULL, ?)
     ON CONFLICT(tbl, remote_id) DO UPDATE SET local_id = 0, reason = 'rejected', peer = excluded.peer, detail = excluded.detail,
       local_row = NULL, remote_row = excluded.remote_row, at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolved_at = NULL, resolution = NULL`,
    a.tbl, a.remoteId, a.peer ?? null, detail, JSON.stringify(a.row));
  return detail;
}

/**
 * A movement that lost. It is reported with the four things he asked for — which movement, which quantity, which device, what
 * the balance was — and it changes nothing. Never a question: there is nothing for him to choose, the drawer already decided.
 */
export async function reportReturnedMovement(db: ADb, a: { remoteId: number; peer: string | null; row: Row; balance: number | null }): Promise<string> {
  const qty = Number(a.row.change_qty ?? 0);
  const item = a.row.item_id === undefined ? '' : (await db.get<{ name: string }>('SELECT name FROM items WHERE id = ?', Number(a.row.item_id)))?.name ?? '';
  const detail = `حركة مخزون ${qty > 0 ? '+' : ''}${qty}${item ? ` على «${item}»` : ''} جاية من ${deviceWord(a.peer)}، والرصيد عندك ${a.balance ?? 0}: اترجعت، والرصيد مش هيتغير`;
  await db.run(
    `INSERT INTO sync_report (tbl, remote_id, peer, detail) VALUES ('stock_movements', ?, ?, ?)
     ON CONFLICT(tbl, remote_id) DO UPDATE SET peer = excluded.peer, detail = excluded.detail, at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), seen_at = NULL`,
    a.remoteId, a.peer, detail);
  return detail;
}

/**
 * A count that lost: the drawer was already different when the count arrived. Reported with the three numbers — what he
 * counted, what the book said when he counted it, and what the book says here now — and it changes nothing.
 */
export async function reportLostCount(db: ADb, a: { remoteId: number; peer: string | null; row: Row; book: number }): Promise<string> {
  const counted = Number(a.row.counted_qty ?? 0);
  const whenCounted = Number(a.row.book_qty ?? 0);
  const item = a.row.item_id === undefined ? '' : (await db.get<{ name: string }>('SELECT name FROM items WHERE id = ?', Number(a.row.item_id)))?.name ?? '';
  const detail = `جرد${item ? ` «${item}»` : ''} جاي من ${deviceWord(a.peer)}: عدّيت ${counted} والرصيد كان ${whenCounted}، والرصيد عندك دلوقتي ${a.book} — الجرد مش هيتطبق، والرصيد مش هيتغير`;
  await db.run(
    `INSERT INTO sync_report (tbl, remote_id, peer, detail) VALUES ('stock_movements', ?, ?, ?)
     ON CONFLICT(tbl, remote_id) DO UPDATE SET peer = excluded.peer, detail = excluded.detail, at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), seen_at = NULL`,
    a.remoteId, a.peer, detail);
  return detail;
}

async function holdConflict(db: ADb, a: { tbl: MergeTable; remoteId: number; localId: number; reason: MergeConflict['reason']; column?: string; localRow: Row | null; remoteRow: Row }): Promise<boolean> {
  // The rule, enforced at the one place a question is created: if the two sides say the same thing he would see, this is not a
  // question. A ledger row that arrived a second time used to be filed as «حركة أرباح» with «مفيش فرق ظاهر» under it — a
  // hundred of them after one upgrade — because the path that recognised the row had already decided it was a disagreement.
  // Nothing is created here when there is nothing to ask, and the caller counts it as unchanged.
  if (a.reason !== 'rejected' && a.localRow && visibleDifference(a.localRow, a.remoteRow).length === 0) return false;
  await db.run(
    `INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, column_name, local_row, remote_row)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(tbl, remote_id) DO UPDATE SET local_id = excluded.local_id, reason = excluded.reason, column_name = excluded.column_name,
       local_row = excluded.local_row, remote_row = excluded.remote_row, at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
       resolved_at = NULL, resolution = NULL`,
    a.tbl, a.remoteId, a.localId, a.reason, a.column ?? null,
    a.localRow ? JSON.stringify(a.localRow) : null, JSON.stringify(a.remoteRow));
  return true;
}

/**
 * Everything one device has, ready to hand to the other. Each row carries its uid so the other side recognises it next
 * time even though ids are translated on arrival.
 */
export async function bundleFrom(db: ADb, from: string): Promise<MergeBundle> {
  const rows: Partial<Record<MergeTable, Row[]>> = {};
  for (const tbl of MERGE_ORDER) {
    rows[tbl] = await db.all<Row>(
      `SELECT t.*, (SELECT u.uid FROM sync_uid u WHERE u.tbl = ? AND u.local_id = t.id) AS __uid FROM ${quote(tbl)} t`,
      tbl);
  }
  return { from, rows };
}

/**
 * The other device's row is gone outright (a hard delete, or a journal entry whose row no longer exists there). Same rule
 * as a soft delete: the computer's version is the row, so a row nothing was done to here is deleted here too, silently.
 * Only a row he actually changed on this device is worth a question — a deletion he did not make is never one.
 */
export async function applyRemoteDelete(db: ADb, tbl: MergeTable, remoteId: number, localId: number | null): Promise<'applied' | 'noticed' | 'nothing'> {
  if (localId === null) return 'nothing';                    // this device never had it: nothing to protect, nothing to ask
  const current = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, localId);
  if (!current) return 'nothing';
  if (!('deleted_at' in current)) return 'nothing';        // a singleton (the shop's details) is never deleted
  if (current.deleted_at !== null && current.deleted_at !== undefined) return 'nothing';
  const before = await db.get<{ snapshot: string }>('SELECT snapshot FROM sync_row WHERE tbl = ? AND local_id = ?', tbl, localId);
  if (before && before.snapshot !== snapshotOf(current)) {
    await noteDeletedElsewhere(db, tbl, remoteId, localId);
    return 'noticed';
  }
  await withJournalPaused(db, async () => {
    await db.run(`UPDATE ${quote(tbl)} SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND deleted_at IS NULL`, localId);
    const gone = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, localId);
    await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')',
      tbl, localId, snapshotOf(gone ?? current));
  });
  return 'applied';
}

/** Records "the other device deleted this" for the owner to see. Never touches the row itself. */
export async function noteDeletedElsewhere(db: ADb, tbl: string, remoteId: number, localId: number | null): Promise<void> {
  await db.run(
    `INSERT INTO sync_notice (tbl, remote_id, local_id, kind) VALUES (?, ?, ?, 'deleted-elsewhere')
     ON CONFLICT(tbl, remote_id, kind) DO UPDATE SET local_id = COALESCE(excluded.local_id, sync_notice.local_id),
       at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE sync_notice.resolved_at IS NULL`,
    tbl, remoteId, localId);
}

/**
 * Would applying this version undo a delivery this device already made? A repair that was delivered here and handed to
 * the customer does not go back to the workshop: `delivered_at` is frozen by the database, and its money is a fact.
 */
const keptDelivery = (current: Row, values: Row): boolean =>
  !!current.delivered_at && (values.delivered_at === null || values.delivered_at === undefined || values.delivered_at === ''
    || values.status !== 'delivered'
    // Both devices handed the device over, seconds apart. The delivery here already happened and its time is part of it,
    // so the other device's time is NOT written over ours — writing it is what the frozen-delivered_at trigger refuses,
    // and that refusal (a plain message, not a coded one) used to kill the whole exchange on every tick.
    || values.delivered_at !== current.delivered_at);

/** How close two payments of the same amount must be to be worth showing him. A note, never a rule. */
export const SUSPECT_WINDOW_MINUTES = 30;

/**
 * The same payment typed by hand on both devices is rarely the same second: the two rows are different timestamps, so his
 * exact-match rule counts both, and the shop can be paid twice. This files a note saying so — with both times — and
 * changes nothing. Dismissing it is his answer that they really are two payments.
 */
async function noteSuspectDuplicate(db: ADb, tbl: string, localId: number, values: Row): Promise<void> {
  const amount = Number(values.amount ?? 0);
  const at = typeof values.paid_at === 'string' ? values.paid_at : '';
  if (!amount || !at) return;
  const parentCol = tbl === 'repair_payments' ? 'repair_id' : 'supplier_id';
  // supplier_payments has no deleted_at: asking for it made this query throw, and the throw took the whole exchange with it
  const hasDeleted = (await db.all<{ name: string }>(`PRAGMA table_info("${tbl}")`)).some((c) => c.name === 'deleted_at');
  const other = await db.get<{ id: number; paid_at: string }>(
    `SELECT id, paid_at FROM "${tbl}"
      WHERE ${parentCol} IS ? AND amount IS ? AND id <> ?${hasDeleted ? ' AND deleted_at IS NULL' : ''}
        AND paid_at <> ?
        AND ABS(julianday(paid_at) - julianday(?)) <= (? / 1440.0)
      ORDER BY ABS(julianday(paid_at) - julianday(?)) LIMIT 1`,
    values[parentCol] as never, amount, localId, at, at, SUSPECT_WINDOW_MINUTES, at);
  if (!other) return;
  const [a, b] = other.paid_at <= at ? [other.paid_at, at] : [at, other.paid_at];
  await db.run(
    `INSERT INTO sync_suspect (tbl, local_id, other_id, amount, a_at, b_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(tbl, local_id, other_id) DO NOTHING`, tbl, other.id, localId, amount, a, b);
}

/**
 * The row this one hangs off, when that row is waiting on his answer here. Declared foreign keys and the polymorphic
 * ref_id pairs both count: the ledger row for a payment points at the repair through ref_type, not through a column.
 */
async function heldParentOf(
  db: ADb, fks: Array<{ column: string; target: string }>,
  poly: { typeColumn: string; tables: Record<string, string> } | undefined,
  values: Row,
): Promise<{ tbl: string; id: number } | null> {
  const candidates: Array<{ tbl: string; id: number }> = [];
  for (const fk of fks) {
    const value = values[fk.column];
    if (value === null || value === undefined || value === '') continue;
    candidates.push({ tbl: fk.target, id: Number(value) });
  }
  if (poly) {
    const target = poly.tables[String(values[poly.typeColumn] ?? '')];
    const value = values.ref_id;
    if (target && value !== null && value !== undefined && value !== '') candidates.push({ tbl: target, id: Number(value) });
  }
  for (const c of candidates) {
    if (!Number.isInteger(c.id)) continue;
    if (await parentHeld(db, c.tbl, c.id)) return c;
  }
  return null;
}

/** Is this row waiting on his answer right now? */
async function parentHeld(db: ADb, tbl: string, localId: number): Promise<boolean> {
  return !!(await db.get<{ x: number }>(
    'SELECT 1 AS x FROM sync_conflict WHERE tbl = ? AND local_id = ? AND resolved_at IS NULL LIMIT 1', tbl, localId));
}

/**
 * The money that was waiting for his answer on this row, applied now that he has answered. It goes through the ordinary
 * merge, with the row exactly as it arrived, so a payment recognised as the same one recorded on both devices is still
 * deduped instead of counted twice.
 */
export async function drainDeferred(db: ADb, parentTbl: string, parentLocalId: number): Promise<MergeResult | null> {
  const waiting = await db.all<{ tbl: string; row: string }>(
    'SELECT tbl, row FROM sync_deferred WHERE parent_tbl = ? AND parent_local_id = ? ORDER BY id', parentTbl, parentLocalId);
  if (!waiting.length) return null;
  await db.run('DELETE FROM sync_deferred WHERE parent_tbl = ? AND parent_local_id = ?', parentTbl, parentLocalId);
  const rows: Partial<Record<MergeTable, Row[]>> = {};
  for (const w of waiting) {
    const tbl = w.tbl as MergeTable;
    (rows[tbl] ??= []).push(JSON.parse(w.row) as Row);
  }
  return await applyMergeBundle(db, { from: 'deferred', rows });
}

export async function applyMergeBundle(db: ADb, bundle: MergeBundle): Promise<MergeResult> {
  const result: MergeResult = { inserted: {}, updated: {}, deduped: {}, unchanged: 0, conflicts: [], skipped: [], deferred: [], rejected: [] };
  const touched = new Map<string, Set<number>>();   // rows this run wrote, re-snapshotted at the end
  // A payment deduped in this apply means its cash and profit rows were written by the device that recorded it first;
  // their own created_at differs by seconds between the two devices, so they cannot match on identity. Remember what
  // was deduped and fold the matching ledger row onto the local one too, but only when that local row really exists.
  const dedupedCollections = new Set<string>();
  const map = new Map<string, Map<number, number>>();      // table -> remote id -> local id

  // A reference also carries the uid of the row it points at, so it resolves even when that row is not in this packet.
  const refUid = (remote: Row, key: string): string | undefined => {
    const refs = (remote as Row & { __refs?: Record<string, string> }).__refs;
    const uid = refs && typeof refs === 'object' ? refs[key] : undefined;
    return typeof uid === 'string' && uid ? uid : undefined;
  };
  const lookupUid = async (tbl: string, uid: string | undefined): Promise<number | undefined> => {
    if (!uid) return undefined;
    const row = await db.get<{ local_id: number }>('SELECT local_id FROM sync_uid WHERE tbl = ? AND uid = ?', tbl, uid);
    return row?.local_id;
  };
  const lookup = async (tbl: string, remoteId: number): Promise<number | undefined> => {
    const cached = map.get(tbl)?.get(remoteId);
    if (cached !== undefined) return cached;
    const row = await db.get<{ local_id: number }>('SELECT local_id FROM id_map WHERE tbl = ? AND remote_id = ?', tbl, remoteId)
      ?? await db.get<{ local_id: number }>('SELECT local_id FROM sync_alias WHERE tbl = ? AND remote_id = ?', tbl, remoteId);
    if (row) { if (!map.has(tbl)) map.set(tbl, new Map()); map.get(tbl)!.set(remoteId, row.local_id); }
    return row?.local_id;
  };
  const remember = async (tbl: string, remoteId: number, localId: number): Promise<void> => {
    if (!map.has(tbl)) map.set(tbl, new Map());
    map.get(tbl)!.set(remoteId, localId);
    // Two remote rows can legitimately become ONE local row (the same payment recorded on both devices, deduped).
    // id_map allows one local row per table, so a second remote id goes to sync_alias instead: every remote id we have
    // ever seen stays translatable, which is what a later row that points at it needs.
    await db.run('INSERT OR IGNORE INTO id_map (tbl, remote_id, local_id) VALUES (?, ?, ?)', tbl, remoteId, localId);
    await db.run('INSERT OR REPLACE INTO sync_alias (tbl, remote_id, local_id) VALUES (?, ?, ?)', tbl, remoteId, localId);
  };

  // ONE transaction around the whole bundle, with the journal paused inside it. Two things the review found:
  //   - a save from the UI landing in the middle of a merge was written while `applying` was 1, so it never reached the
  //     journal and the other device never heard about it; inside a transaction it either lands before or after the apply;
  //   - a crash between a row insert and its uid/id_map write left a half-applied bundle. The uid trigger had already given
  //     that row a random uid, so the next attempt could not recognise it. Now the bundle is all-or-nothing.
  // The flag is reset in a finally as well: whatever happens, this device records its own changes again.
  return txFor(db).run(async () => {
  try {
  await withJournalPaused(db, async () => {
    // Whatever waited here for a row that had not arrived is tried again now, in the same transaction, exactly as it came:
    // the moment the repair is here the money goes in with it, and a row that applied once is not applied twice (the merge
    // recognises it by its uid).
    if (bundle.from !== 'deferred') {
      const waiting = await db.all<{ tbl: string; remote_id: number; row: string }>('SELECT tbl, remote_id, row FROM sync_waiting ORDER BY id');
      for (const w of waiting) {
        const tbl = w.tbl as MergeTable;
        if (!MERGE_ORDER.includes(tbl)) continue;
        const rows = (bundle.rows[tbl] ??= []);
        if (rows.some((r) => Number(r.id) === Number(w.remote_id))) continue;
        rows.push(JSON.parse(w.row) as Row);
      }
    }
    // A row can point at a row that only arrives later in the same bundle (a capital row that references the profit
    // row written with it), and MERGE_ORDER cannot order every pair. So the whole order is walked again for the rows
    // that were waiting on a reference; only a row still unresolved after the last pass is held for the owner.
    for (let pass = 0; pass < 3; pass++) {
    let deferred = 0;
    for (const tbl of MERGE_ORDER) {
      const rows = bundle.rows[tbl];
      if (!rows?.length) continue;
      const cols = await columnsOf(db, tbl);
      const fks = await foreignKeys(db, tbl);
      const poly = POLYMORPHIC[tbl];
      for (const remote of rows) {
        const remoteId = Number(remote.id);
        if (!Number.isInteger(remoteId)) { result.skipped.push({ tbl, remoteId, why: 'no id' }); continue; }

        // translate every reference to a local id; a reference we have not seen yet blocks the row
        const values: Row = {};
        let missing: string | undefined;
        for (const [key, value] of Object.entries(remote)) {
          if (key === 'id' || !cols.has(key) || DERIVED[tbl]?.includes(key)) continue;
          const fk = fks.find((f) => f.column === key);
          if (fk && value !== null) {
            let mapped = await lookup(fk.target, Number(value));
            if (mapped === undefined) mapped = await lookupUid(fk.target, refUid(remote, key));
            if (mapped === undefined) { missing = key; break; }
            await remember(fk.target, Number(value), mapped);
            values[key] = mapped;
          } else if (poly && key === 'ref_id' && value !== null) {
            const type = String(remote[poly.typeColumn] ?? '');
            const target = poly.tables[type];
            let mapped = target ? await lookup(target, Number(value)) : undefined;
            if (mapped === undefined) mapped = target ? await lookupUid(target, refUid(remote, 'ref_id')) : undefined;
            if (mapped === undefined) { missing = key; break; }
            if (target) await remember(target, Number(value), mapped);
            values[key] = mapped;
          } else values[key] = value;
        }
        try {
        // A delete travels as a column only to a device that has never had the row: there it is the computer's version as it
        // is, and there is nothing of his to protect. On a row this device already holds, the marker is dropped here and
        // handled further down (applied silently when nothing was done to it here, reported when something was).
        const remoteDeleted = values.deleted_at !== undefined && values.deleted_at !== null && values.deleted_at !== '';
        if (!remoteDeleted) delete values.deleted_at;
        if (missing) {
          if (pass < 2) { deferred++; continue; }   // the row it points at may arrive later in this same apply
          // The row it points at is not here and will not be in this bundle: it waits, in the shape it arrived, and is
          // replayed on every exchange until the row it needs is here. Not a question — there is nothing here to compare
          // it with, and asking him to pick between an empty side and the real value is not a question he can answer.
          await db.run(
            `INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(tbl, remote_id) DO UPDATE SET column_name = excluded.column_name, peer = excluded.peer,
               row = excluded.row, tries = sync_waiting.tries + 1`,
            tbl, remoteId, missing, bundle.from ?? null, JSON.stringify(remote));
          (result.waiting ??= []).push({ tbl, remoteId, column: missing });
          continue;
        }

        // A count is an absolute quantity: it only means anything against the book it was taken on. If movements have arrived
        // here since, the count LOSES — reported with the numbers, and the quantity is left exactly as it is.
        if (tbl === 'stock_movements' && values.counted_qty !== undefined && values.counted_qty !== null) {
          const book = values.item_id === undefined ? null : (await db.get<{ quantity: number }>('SELECT quantity FROM items WHERE id = ?', Number(values.item_id)))?.quantity ?? null;
          if (book !== null && Number(values.book_qty) !== book) {
            const detail = await reportLostCount(db, { remoteId, peer: bundle.from ?? null, row: values, book });
            result.rejected!.push({ tbl, remoteId, why: detail });
            continue;
          }
        }

        // Everything that hangs off a row still waiting on his answer here waits with it: a payment, an item, a status
        // change, the ledger row that goes with the money. Otherwise the card shows money collected on a repair still in
        // الصيانة, or a ledger that already counts cash the repair itself has not acknowledged.
        const heldParent = await heldParentOf(db, fks, poly, values);
        const mustWait = async (): Promise<boolean> => {
          if (!heldParent) return false;
          await db.run(
            `INSERT INTO sync_deferred (tbl, remote_id, parent_tbl, parent_local_id, row) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(tbl, remote_id) DO UPDATE SET parent_local_id = excluded.parent_local_id, row = excluded.row`,
            tbl, remoteId, heldParent.tbl, heldParent.id, JSON.stringify(remote));
          result.deferred.push({ tbl, remoteId, parent: heldParent.tbl });
          return true;
        };

        // a row that has been here before comes back under this device's uid, whatever id it carries now
        const uid = typeof remote.__uid === 'string' && remote.__uid ? remote.__uid : undefined;
        const byUid = uid ? await db.get<{ local_id: number }>('SELECT local_id FROM sync_uid WHERE tbl = ? AND uid = ?', tbl, uid) : undefined;
        if (byUid) await remember(tbl, remoteId, byUid.local_id);
        let known = byUid ? byUid.local_id : await lookup(tbl, remoteId);
        if (known === undefined && SINGLETON[tbl] !== undefined) {
          const single = await db.get<{ id: number }>(`SELECT id FROM ${quote(tbl)} WHERE id = ?`, SINGLETON[tbl] as number);
          if (single) { await remember(tbl, remoteId, single.id); known = single.id; }
        }
        if (known === undefined) {
          const natural = NATURAL_KEY[tbl];
          const value = natural ? values[natural] : undefined;
          if (natural && value !== undefined && value !== null) {
            // A shared code means the same PHYSICAL row only when the one here is a tombstone — the device he deleted whose
            // older copy came back. Two devices that each numbered their first repair DV-0001 are two different devices: the
            // arriving one gets a code of its own below, exactly as before, instead of being folded onto the local row.
            const same = natural === 'device_code'
              ? await db.get<{ id: number; deleted_at: string | null }>(`SELECT id, deleted_at FROM ${quote(tbl)} WHERE ${quote(natural)} = ?`, value as never)
              : await db.get<{ id: number }>(`SELECT id FROM ${quote(tbl)} WHERE ${quote(natural)} = ?`, value as never);
            const liveCollision = natural === 'device_code' && same !== undefined && !(same as { deleted_at?: string | null }).deleted_at;
            if (same && !liveCollision) {
              await remember(tbl, remoteId, same.id);
              const local = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, same.id);
              // The same physical row, arriving with a uid this device never saw (the other device made its own copy of it
              // before the link). If what is here is a tombstone, the clock decides — never a new row beside it, which is
              // how a device he deleted came back.
              if (local && local.deleted_at !== null && local.deleted_at !== undefined) {
                if (String(values.updated_at ?? '') > String(local.deleted_at)) {
                  const backKeys = Object.keys(values).filter((k) => k !== 'id' && k !== 'deleted_at');
                  await db.run(`UPDATE ${quote(tbl)} SET ${backKeys.map((k) => `${quote(k)} = ?`).join(', ')}, deleted_at = NULL WHERE id = ?`,
                    ...backKeys.map((k) => values[k] as never), same.id);
                  const back = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, same.id);
                  await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot', tbl, same.id, snapshotOf(back ?? values));
                  await noteRecent(db, tbl, same.id, 'update');
                  result.updated[tbl] = (result.updated[tbl] ?? 0) + 1;
                  if (!touched.has(tbl)) touched.set(tbl, new Set());
                  touched.get(tbl)!.add(same.id);
                } else {
                  result.skipped.push({ tbl, remoteId, why: 'deleted here, the copy arriving is older' });
                }
                continue;
              }
              const identical = !!local && sameContent(local, { ...values, id: same.id });
              if (identical || (local && visibleDifference(local, values).length === 0)) {
                await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot', tbl, same.id, snapshotOf(local ?? values));
                result.unchanged++;
              } else {
                const asked = await holdConflict(db, { tbl, remoteId, localId: same.id, reason: 'changed-here', column: natural, localRow: local ?? null, remoteRow: values });
                if (asked) result.conflicts.push({ tbl, remoteId, localId: same.id, reason: 'changed-here', column: natural });
                else result.unchanged++;
              }
              continue;
            }
          }
        }
        if (known === undefined) {
          // the same ledger event may already be here (entered on both devices): map onto it, do not count it twice
          // the twin of a payment that was just recognised as the same event: fold it onto the local row when there is one
          if (tbl === 'capital_transactions' || tbl === 'profit_transactions') {
            const key = `${values.kind}|${values.ref_type}|${values.ref_id}|${values.amount}`;
            if (dedupedCollections.has(key)) {
              const twin = await db.get<{ id: number }>(
                `SELECT id FROM ${quote(tbl)} WHERE kind IS ? AND ref_type IS ? AND ref_id IS ? AND amount IS ? LIMIT 1`,
                values.kind as never, values.ref_type as never, values.ref_id as never, values.amount as never);
              if (twin) {
                await remember(tbl, remoteId, twin.id);
                result.deduped[tbl] = (result.deduped[tbl] ?? 0) + 1;
                continue;
              }
            }
          }
          const identity = LEDGER_IDENTITY[tbl];
          if (identity && identity.every((k) => values[k] !== undefined)) {
            const found = await db.get<{ id: number }>(
              `SELECT id FROM ${quote(tbl)} WHERE ${identity.map((k) => `${quote(k)} IS ?`).join(' AND ')} LIMIT 1`,
              ...identity.map((k) => values[k] as never));
            if (found) {
              await remember(tbl, remoteId, found.id);
              await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot', tbl, found.id, snapshotOf((await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, found.id)) ?? values));
              result.deduped[tbl] = (result.deduped[tbl] ?? 0) + 1;
              // A payment is the one kind of row where "the same event" can also be a second real payment. The copy that
              // was not counted is kept, with the values it arrived with, so he can put it back if it was real. Never a
              // silent loss, and never a double count until he says so.
              if (tbl === 'repair_payments' || tbl === 'supplier_payments') {
                await db.run(
                  `INSERT INTO sync_dropped (tbl, remote_id, local_id, row) VALUES (?, ?, ?, ?)
                   ON CONFLICT(tbl, remote_id) DO UPDATE SET local_id = excluded.local_id, row = excluded.row
                   WHERE sync_dropped.restored_id IS NULL`, tbl, remoteId, found.id, JSON.stringify(values));
              }
              if (tbl === 'repair_payments') dedupedCollections.add(`repair_collection|repair|${values.repair_id}|${values.amount}`);
              continue;
            }
          }
          if (tbl === 'repairs') {
            // device_code and repair_number are UNIQUE and both devices count from 1. The incoming row keeps its DISPLAY
            // code (prefix + the number its device recorded) and takes fresh storage values from this device's counters,
            // which nobody sees. Without this the first merge would collide on repair #1.
            const recorded = Number(remote.code_number ?? String(remote.device_code ?? '').slice(3)) || null;
            values.code_number = recorded;
            const taken = async (col: string, v: unknown): Promise<boolean> =>
              (await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM repairs WHERE ${col} = ?`, v as never))!.n > 0;
            const nextSeq = async (name: string): Promise<number> =>
              ((await db.get<{ value: number }>('UPDATE sequences SET value = value + 1 WHERE name = ? RETURNING value', name))!).value;
            // the counter can lag behind rows that were imported, so keep asking until the value is free
            const allocate = async <T>(col: string, fmt: (n: number) => T, name: string): Promise<T> => {
              for (let attempt = 0; attempt < 1000; attempt++) {
                const candidate = fmt(await nextSeq(name));
                if (!(await taken(col, candidate))) return candidate;
              }
              throw new Error(`no free ${col}`);
            };
            if (await taken('device_code', values.device_code))
              values.device_code = await allocate('device_code', (n) => `DV-${String(n).padStart(4, '0')}`, 'device_code');
            if (await taken('repair_number', values.repair_number))
              values.repair_number = await allocate('repair_number', (n) => n, 'repair_number');
          }
          const keys = Object.keys(values);
          if (await mustWait()) continue;
          const info = await db.run(`INSERT INTO ${quote(tbl)} (${keys.map(quote).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => values[k] as never));
          const localId = Number(info.lastId);
          await remember(tbl, remoteId, localId);
          await db.run(
            'INSERT INTO sync_uid (tbl, local_id, uid) SELECT ?, ?, COALESCE(?, lower(hex(randomblob(16)))) ON CONFLICT(tbl, local_id) DO UPDATE SET uid = excluded.uid',
            tbl, localId, uid ?? null);
          // snapshot the row as it really is here, including columns a trigger filled in
          const inserted = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, localId);
          await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')', tbl, localId, snapshotOf(inserted ?? values));
          // No question about a row this device never had: it now holds the computer's row, deletion and all, which is
          // exactly the copy he asked for. A notice here would tell him «الكومبيوتر شال الحاجة دي» about something he never
          // entered, and ask him to confirm a deletion he did not make.
          // A question this device already asked about this row — «مفيش مرجع» while the row it points at had not arrived —
          // is answered by the row arriving and applying. It closes here by itself: he must never be shown a choice between
          // an empty value and the real one for a row that was never really in doubt.
          await db.run(`UPDATE sync_conflict SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = 'remote'
                        WHERE tbl = ? AND resolved_at IS NULL AND (remote_id = ? OR local_id = ?)`, tbl, remoteId, localId);
          // A question this device already asked about this row is answered by the row arriving, and it stops waiting here.
          await db.run(`UPDATE sync_conflict SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = 'remote'
                        WHERE tbl = ? AND resolved_at IS NULL AND (remote_id = ? OR local_id = ?)`, tbl, remoteId, localId);
          await db.run('DELETE FROM sync_waiting WHERE tbl = ? AND remote_id = ?', tbl, remoteId);
          if (tbl === 'repair_payments' || tbl === 'supplier_payments') await noteSuspectDuplicate(db, tbl, localId, values);
          await noteRecent(db, tbl, localId, 'insert');          // what the settings screen lists as "came from the other device"
          result.inserted[tbl] = (result.inserted[tbl] ?? 0) + 1;
          if (!touched.has(tbl)) touched.set(tbl, new Set());
          touched.get(tbl)!.add(localId);
          continue;
        }

        // The owner already settled this row on the other device: its version is the agreed one, so it is applied without
        // asking again (this is what makes his answer travel instead of being undone by the next packet).
        const agreed = remote.__agreed === 1 || remote.__agreed === true;
        // This row was settled here and the settled value has not finished travelling yet: an older version of it from
        // the other device must not undo his answer. It is reported, never applied, and the mark goes away by itself once
        // the agreed value is delivered.
        if (!agreed) {
          const settled = await db.get<{ rejected: string | null }>('SELECT rejected FROM sync_agreed WHERE tbl = ? AND local_id = ?', tbl, known);
          // exactly the version he turned down, coming back because the other device has not heard the answer yet
          if (settled?.rejected && settled.rejected === snapshotOf(values)) {
            result.skipped.push({ tbl, remoteId, why: 'settled here' });
            continue;
          }
        }
        const current = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, known);
        if (!current) { result.skipped.push({ tbl, remoteId, why: 'mapped row is gone' }); continue; }
        if (SINGLETON[tbl] !== undefined) {
          // One row, last writer wins — by the row's own updated_at, the same stamp the rest of the app orders by. A phone
          // that has just installed holds an empty row with an old stamp, so the computer's real name lands on the first
          // exchange, and a change he makes afterwards is the newest thing either device has.
          const theirs = String(values.updated_at ?? '');
          const mine = String(current.updated_at ?? '');
          if (!(theirs > mine)) { result.skipped.push({ tbl, remoteId, why: 'older than what is here' }); continue; }
          const keys = Object.keys(values).filter((k) => k !== 'id');
          await db.run(`UPDATE ${quote(tbl)} SET ${keys.map((k) => `${quote(k)} = ?`).join(', ')} WHERE id = ?`,
            ...keys.map((k) => values[k] as never), known);
          const after = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, known);
          await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')',
            tbl, known, snapshotOf(after ?? values));
          result.updated[tbl] = (result.updated[tbl] ?? 0) + 1;
          continue;
        }
        // A delete is a decision with a TIME on it, not a disagreement and not an absence. Every row that can be deleted
        // carries `deleted_at`, and the merge decides by the same clock it uses everywhere else: the newer of "this row was
        // deleted at X" and "this row was edited at Y" is the row. So an older copy can never bring back something he
        // deleted, and a genuine edit made AFTER the delete does bring it back, because that is exactly what he did.
        // Nothing here asks him a question: a deletion is never a disagreement.
        const localDeleted = 'deleted_at' in current && current.deleted_at !== null && current.deleted_at !== undefined;
        if ('deleted_at' in current) {
          const mineGone = localDeleted ? String(current.deleted_at) : '';
          const theirsGone = remoteDeleted ? String(values.deleted_at) : '';
          if (mineGone && theirsGone) { result.skipped.push({ tbl, remoteId, why: 'deleted on both devices' }); continue; }
          if (theirsGone) {
            // Their tombstone against this device's row: newer wins, and the tombstone carries its own time.
            if (theirsGone > String(current.updated_at ?? '')) {
              await db.run(`UPDATE ${quote(tbl)} SET deleted_at = ?, updated_at = ? WHERE id = ?`,
                theirsGone, theirsGone, known);
              const gone = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, known);
              await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')',
                tbl, known, snapshotOf(gone ?? current));
              result.skipped.push({ tbl, remoteId, why: 'deleted on the other device' });
            } else {
              // His edit here is newer than their delete: the row stands, and nothing is asked.
              result.skipped.push({ tbl, remoteId, why: 'edit here is newer than the delete' });
            }
            continue;
          }
          if (mineGone) {
            // This device deleted it. Only a genuinely NEWER edit from there brings it back.
            if (!(String(values.updated_at ?? '') > mineGone)) {
              result.skipped.push({ tbl, remoteId, why: 'deleted here, the copy arriving is older' });
              continue;
            }
            const keys = Object.keys(values).filter((k) => k !== 'id' && k !== 'deleted_at');
            await db.run(`UPDATE ${quote(tbl)} SET ${keys.map((k) => `${quote(k)} = ?`).join(', ')}, deleted_at = NULL WHERE id = ?`,
              ...keys.map((k) => values[k] as never), known);
            const back = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, known);
            await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')',
              tbl, known, snapshotOf(back ?? values));
            await noteRecent(db, tbl, known, 'update');
            result.updated[tbl] = (result.updated[tbl] ?? 0) + 1;
            if (!touched.has(tbl)) touched.set(tbl, new Set());
            touched.get(tbl)!.add(known);
            continue;
          }
        }
        const stored = await db.get<{ snapshot: string }>('SELECT snapshot FROM sync_row WHERE tbl = ? AND local_id = ?', tbl, known);
        if (!agreed && stored && stored.snapshot !== snapshotOf(current)) {
          // This row changed here since the last agreement. That is only a question if the other device changed it
          // TOO. The other side's packet sits in the folder until it has something new to send, so the version arriving
          // can be the one we already agreed on — the other device simply has not heard about our edit yet. Asking
          // about that is the bug he saw: a delete or an edit on the phone came back as «اتغيروا على الجهازين» while
          // the computer had changed nothing.
          const agreed = agreedValues(stored.snapshot);
          // only the columns this device would actually take: the other device's own storage numbers and its
          // timestamps always differ and say nothing about whether it changed the row
          const theirsMoved = Object.keys(values).some((k) => !LOCAL_ONLY.has(k) && k in agreed && String(agreed[k] ?? '') !== String(values[k] ?? ''));
          if (!theirsMoved) { result.skipped.push({ tbl, remoteId, why: 'nothing new from the other device' }); continue; }
          // The other device has already read this device's change and built on it: every column changed here carries the
          // same value over there. Nothing of ours can be lost by taking its version, so there is nothing to ask about —
          // this is the ordinary case of one device editing and the other delivering, and it must not become a question.
          const mine = Object.keys(current).filter((k) => !LOCAL_ONLY.has(k) && k in agreed && String(agreed[k] ?? '') !== String(current[k] ?? ''));
          const theirsHasMine = mine.every((k) => k in values && String(values[k] ?? '') === String(current[k] ?? ''));
          if (!theirsHasMine) {
            if (visibleDifference(current, values).length === 0) {
              // both sides touched it, neither changed anything he can see: nothing to ask, and the baseline moves so the
              // same nothing does not come back as a question on the next exchange
              await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')', tbl, known, snapshotOf(current));
              result.skipped.push({ tbl, remoteId, why: 'no visible difference' });
              continue;
            }
            await holdConflict(db, { tbl, remoteId, localId: known, reason: 'changed-here', localRow: current, remoteRow: values });
            result.conflicts.push({ tbl, remoteId, localId: known, reason: 'changed-here' });
            continue;
          }
          // our own version of those columns is what arrived, so anything of ours still waiting to be sent about this row
          // would only put the older row back on the other device
          await db.run(`UPDATE change_log SET superseded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                        WHERE tbl = ? AND row_id = ? AND sent_at IS NULL AND superseded_at IS NULL`, tbl, known);
        }
        const changedHere = stored === undefined && !agreed;   // never synced before: treat as a conflict only if it differs
        const keys = Object.keys(values).filter((k) => !LOCAL_ONLY.has(k) && String(current[k] ?? '') !== String(values[k] ?? ''));
        if (!changedHere && keys.length === 0) { result.unchanged++; continue; }
        if (changedHere) {
          if (visibleDifference(current, values).length === 0) {
            await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot', tbl, known, snapshotOf(current));
            result.skipped.push({ tbl, remoteId, why: 'no visible difference' });
            continue;
          }
          await holdConflict(db, { tbl, remoteId, localId: known, reason: 'changed-here', localRow: current, remoteRow: values });
          result.conflicts.push({ tbl, remoteId, localId: known, reason: 'changed-here' });
          continue;
        }
        if (await mustWait()) continue;
        // A delivery is never undone. This row is delivered here and the version arriving is not: the delivery and the
        // money that came with it stand, and the two columns that carry it are left exactly as they are. The answer that
        // would undo it is refused where he taps it (conflicts.ts), so this is the older-build path — and an exchange
        // must never fail over it.
        const applied = keptDelivery(current, values) ? keys.filter((k) => k !== 'delivered_at' && k !== 'status') : keys;
        if (applied.length === 0) { result.skipped.push({ tbl, remoteId, why: 'already delivered here' }); continue; }
        await db.run(`UPDATE ${quote(tbl)} SET ${applied.map((k) => `${quote(k)} = ?`).join(', ')} WHERE id = ?`, ...applied.map((k) => values[k] as never), known);
        if (agreed) {
          // The agreed value is now the row. Anything of ours still waiting to be sent about this row is the version the
          // owner just overruled, so it stops travelling instead of putting the old value back on the next exchange.
          // (Unless this device is the one that settled it: then its own entry IS the agreed value.)
          const mine = await db.get<{ x: number }>('SELECT 1 AS x FROM sync_agreed WHERE tbl = ? AND local_id = ?', tbl, known);
          if (!mine) {
            await db.run(`UPDATE change_log SET superseded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                          WHERE tbl = ? AND row_id = ? AND sent_at IS NULL AND superseded_at IS NULL`, tbl, known);
            // Publish the row as it now stands. Otherwise the packet still sitting in the folder is the one with our old
            // version, and the other device would read it after its own answer expired and undo it.
            await db.run('INSERT INTO change_log (tbl, row_id, op, actor) VALUES (?, ?, \'update\', \'sync\')', tbl, known);
          }
          // Whatever we were about to ask about this row is answered now, and it is not waiting any more.
          await db.run(`UPDATE sync_conflict SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = 'remote'
                        WHERE tbl = ? AND resolved_at IS NULL AND (local_id = ? OR remote_id = ?)`, tbl, known, remoteId);
          await db.run('DELETE FROM sync_waiting WHERE tbl = ? AND remote_id = ?', tbl, remoteId);
        }
        const after = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, known);
        await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')', tbl, known, snapshotOf(after ?? {}));
        await noteRecent(db, tbl, known, 'update');
        result.updated[tbl] = (result.updated[tbl] ?? 0) + 1;
        if (!touched.has(tbl)) touched.set(tbl, new Set());
        touched.get(tbl)!.add(known);
        } catch (e) {
          // One row must not stop the rest of the bundle, and must not be invisible either. A CONSTRAINT is about the row;
          // anything else is only fatal when it is about the CONNECTION (a broken file, a full disk, a busy lock) — a
          // statement that fails here fails because of this one row, and the run used to die anonymously as
          // «خطأ داخلي في قاعدة البيانات» with no row named. After ten in a row the cause is clearly not one row, so the
          // original error goes up and the run reports it.
          // ONLY a constraint rejection is about this one row. Anything else — a database error, a broken file, a busy
          // lock — takes the whole bundle down with it: a half-applied bundle is worse than a failed sync, and the
          // transaction rolls it back.
          if (!isRowRejection(e)) throw e;
          // A stock movement is the exception: by his rule the parts physically sit in one place, the device that applied
          // the change FIRST wins, and the second movement is RETURNED — a report he reads, not a question he answers.
          if (tbl === 'stock_movements') {
            const itemId = values.item_id === undefined ? null : Number(values.item_id);
            const balance = itemId === null ? null : (await db.get<{ quantity: number }>('SELECT quantity FROM items WHERE id = ?', itemId))?.quantity ?? null;
            const detail = await reportReturnedMovement(db, { remoteId, peer: bundle.from ?? null, row: values, balance });
            result.rejected!.push({ tbl, remoteId, why: detail });
            continue;
          }
          const raw = e instanceof Error ? e.message : String(e);
          // Filing it can fail too (a bookkeeping table that is itself unusable). The row is still one row: it is reported
          // with the raw reason rather than taking the whole exchange down with it.
          const detail = await holdRejected(db, { tbl, remoteId, peer: bundle.from, row: values, message: raw })
            .catch(() => `${tbl}#${remoteId}: ${raw}`);
          result.rejected!.push({ tbl, remoteId, why: detail });
        }
      }
    }
    if (deferred === 0) break;   // nothing waited on a reference: one pass was enough
    }
    // Columns a trigger maintains (items.quantity) change again when the movement rows land, so the snapshot is taken
    // once the whole bundle is in: that is the state this device and the other one now agree on.
    for (const [tbl, ids] of touched) {
      for (const id of ids) {
        const row = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, id);
        if (!row) continue;
        await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')', tbl, id, snapshotOf(row));
      }
    }
  });
  } finally {
    await db.run('UPDATE sync_state SET applying = 0 WHERE id = 1');
  }
  return result;
  });
}
