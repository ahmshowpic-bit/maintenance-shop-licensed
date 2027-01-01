/**
 * Applying another device's rows into this database — protocol 2.
 *
 * The owner's rules, as this file enforces them:
 *  - Different-field edits to the same record both apply. Each change carries the base values its author saw, so a
 *    field whose current value still equals the base takes the new value, whatever happened to the other fields.
 *  - Same field edited from the same base on both devices: the edit Firestore accepted first wins on BOTH devices,
 *    the other value is written to the review log (sync_review) — never lost, never a blocking question, and the
 *    device clock is never consulted. An edit made after seeing the new value has that value as its base, so it is
 *    sequential and applies normally.
 *  - A delete is a versioned tombstone. Concurrent delete vs edit: the record stays deleted and the edit goes to
 *    the review log. An old copy never resurrects it; only an edit whose base shows the author had seen the
 *    tombstone (a deliberate restore) brings it back.
 *  - Financial movements are append-only: inserts only, identified by their uid alone. Two identical movements are
 *    two real movements and both land; the same movement re-delivered lands once because its uid is known. A
 *    rewrite or erase attempt arriving by sync goes to the review log and changes nothing.
 *  - Derived columns (items.quantity, paid_amount) are not content: a quantity change is not a manual edit and
 *    never blocks a purchase-price correction.
 *
 * Row ids are still per-device: an arriving row gets a new local id, references are rewritten through id_map and
 * the uid each reference carries (__refs). The whole bundle applies in one transaction with the journal paused.
 */
import type { ADb } from '../database/adb';
import { txFor } from '../database/adb';
import { rejectionDetail, deviceWord } from './syncWords';
import { withJournalPaused } from '../database/changeLog';
import { noteRecent } from './recent';
import {
  DERIVED, LEDGER_TABLES, LOCAL_ONLY, MERGE_ORDER, NOT_CONTENT, POLYMORPHIC, TOMBSTONE_ONLY_TABLES,
  columnsOf, foreignKeys, isContentColumn, sameValue,
  type MergeTable, type Row,
} from './canonical';
import { compareRevision } from './revision';

/** The tables whose rows are money: a repeat of one of them is a second payment unless the identity proves otherwise. */
const ACCOUNTING_TABLES = new Set(['repair_payments', 'supplier_payments', 'supplier_payment_allocations',
  'stock_movements', 'capital_transactions', 'profit_transactions']);

export { DERIVED, LEDGER_TABLES, MERGE_ORDER, POLYMORPHIC, foreignKeys };
export type { MergeTable, Row };

/**
 * Diagnostic only now: the columns that make two ledger rows look like the same event, used by the compare screen
 * to COUNT exact-copy groups. The merge itself never folds by these — duplication is judged by uid alone.
 */
export const LEDGER_IDENTITY: Partial<Record<MergeTable, readonly string[]>> = {
  repair_payments: ['repair_id', 'amount', 'paid_at'],
  supplier_payments: ['supplier_id', 'amount', 'paid_at'],
  supplier_payment_allocations: ['payment_id', 'purchase_id', 'amount'],
  capital_transactions: ['amount', 'kind', 'ref_type', 'ref_id', 'created_at'],
  profit_transactions: ['amount', 'kind', 'ref_type', 'ref_id', 'created_at'],
  repair_status_history: ['repair_id', 'to_status', 'changed_at'],
};

/** Reference rows seeded identically on both devices; matched by name and adopting the arriving uid. */
const NATURAL_KEY: Partial<Record<MergeTable, string>> = { categories: 'name', device_models: 'name' };

/** One row on every device (the shop's own details), matched by its fixed id. */
const SINGLETON: Partial<Record<MergeTable, number>> = { shop_profile: 1 };

export interface MergeBundle { from: string; rows: Partial<Record<MergeTable, Row[]>> }
export interface MergeOptions { skipWaiting?: ReadonlySet<string> }
/** A movement that would take an item below zero is retried this many times before it becomes a report he reads. */
export const STOCK_BASE_MAX_TRIES = 5;

export interface MergeConflict { tbl: MergeTable; remoteId: number; localId: number; reason: 'changed-here' | 'missing-reference' | 'rejected'; column?: string }
export interface MergeResult {
  inserted: Record<string, number>; updated: Record<string, number>; deduped: Record<string, number>;
  unchanged: number; conflicts: MergeConflict[];
  skipped: Array<{ tbl: string; remoteId: number; why: string }>;
  deferred: Array<{ tbl: string; remoteId: number; parent: string }>;
  waiting?: Array<{ tbl: string; remoteId: number; column?: string }>;
  rejected?: Array<{ tbl: string; remoteId: number; why: string }>;
  /** values that lost and were written to the review log this run */
  reviewed?: number;
}

/** Change metadata a row can carry from the queue (all optional: bundles and parents arrive without it). */
export interface ChangeMeta {
  __uid?: string;
  __refs?: Record<string, string>;
  /** the values the author saw for the fields they changed, and whether the row was deleted in their base */
  __base?: { fields: Record<string, unknown>; deleted: boolean } | null;
  __changed?: string[];
  /** row carries changed fields only; never insert it as a new row */
  __partial?: boolean;
  __author?: string;
  __seq?: number;
  /** when Firestore accepted the change (its createTime): the only order a same-field conflict is judged by */
  __acceptedAt?: string | null;
  __changeId?: string;
}

export const isConnectionFailure = (e: unknown): boolean => {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^SQLITE_(IOERR|CORRUPT|FULL|NOMEM|BUSY|LOCKED|PROTOCOL|INTERRUPT|NOTADB|CANTOPEN|READONLY)/.test(code);
};

export const isRowRejection = (e: unknown): boolean => {
  const message = e instanceof Error ? e.message : String(e);
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT')) return true;
  if (/unique constraint failed|check constraint failed|not null constraint failed|foreign key constraint failed/i.test(message)) return true;
  if (/cannot store .* value in .* column|datatype mismatch/i.test(message)) return true;
  return /^[A-Z][A-Z_]{3,}: /.test(message.trim());
};

const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;

/**
 * Owner-edit balance guards must not judge rows arriving by sync. Snapshot rows are
 * staged in uid order, so a profit withdrawal can land before the collection that
 * funded it; trg_pt_no_overdraw then aborted the whole first transfer («المبلغ أكبر
 * من رصيد الأرباح», stuck at 0 of 2) even though the computer's final balance is
 * sound. Rows from the other device are its authoritative state and apply as-is;
 * derived balances settle after. The guard is lifted only inside the apply
 * transaction and restored verbatim, so a local owner withdrawal above the balance
 * stays refused. Nested applies find it already lifted and leave restoration to
 * the outermost caller.
 */
export async function withBalanceGuardsLifted<T>(db: ADb, fn: () => Promise<T>): Promise<T> {
  const trigger = await db.get<{ sql: string }>(
    "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_pt_no_overdraw' AND sql IS NOT NULL");
  if (!trigger) return fn();
  await db.run('DROP TRIGGER trg_pt_no_overdraw');
  try {
    return await fn();
  } finally {
    await db.run(trigger.sql);
  }
}


/** The columns he would actually see differ: content only — never timestamps, storage codes or derived sums. */
export const visibleDifference = (a: Row, b: Row, tbl = ''): string[] =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => isContentColumn(tbl, k))
    .sort()
    .filter((k) => !sameValue(a[k], b[k]));

/** The agreed version of a row, by column, read back from the snapshot this device keeps for it. */
export const agreedValues = (snapshot: string): Record<string, unknown> => {
  try {
    const pairs = JSON.parse(snapshot) as Array<[string, unknown]>;
    return Object.fromEntries(pairs);
  } catch { return {}; }
};

/**
 * A row's agreed baseline, order-independent. Derived columns and photo_count are excluded: a stock movement
 * changing quantity is not a manual edit of the item, and treating it as one is what used to block a
 * purchase-price correction behind a question nobody should have been asked.
 */
export const snapshotOf = (row: Row, tbl = ''): string =>
  JSON.stringify(Object.keys(row).sort()
    .filter((k) => k !== 'snapshot' && !k.startsWith('__') && !(DERIVED[tbl as MergeTable]?.includes(k)) && k !== 'photo_count')
    .map((k) => [k, row[k] ?? null]));

/** A value that says nothing at all: absence, never an edit worth reporting or a value that "lost". */
const nothing = (v: unknown): boolean => v === null || v === undefined || v === '';

/** The review log: a value that lost, kept with both sides and both authors. Never blocks, never silently drops. */
export async function logReview(db: ADb, a: {
  tbl: string; uid?: string | null; localId?: number | null; column?: string | null; reason: string;
  kept: unknown; lost: unknown; keptAuthor?: string | null; lostAuthor?: string | null; changeId?: string | null;
}): Promise<void> {
  const text = (v: unknown): string | null => (v === undefined ? null : typeof v === 'string' ? v : JSON.stringify(v));
  await db.run(
    `INSERT INTO sync_review (tbl, uid, local_id, column_name, reason, kept_value, lost_value, kept_author, lost_author, change_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    a.tbl, a.uid ?? null, a.localId ?? null, a.column ?? null, a.reason,
    text(a.kept), text(a.lost), a.keptAuthor ?? null, a.lostAuthor ?? null, a.changeId ?? null);
}

export interface ReviewEntry {
  id: number; at: string; tbl: string; uid: string | null; localId: number | null; column: string | null;
  reason: string; kept: string | null; lost: string | null; keptAuthor: string | null; lostAuthor: string | null;
}
export async function openReview(db: ADb, limit = 100): Promise<ReviewEntry[]> {
  return await db.all<ReviewEntry>(
    `SELECT id, at, tbl, uid, local_id AS localId, column_name AS column, reason, kept_value AS kept,
            lost_value AS lost, kept_author AS keptAuthor, lost_author AS lostAuthor
       FROM sync_review WHERE seen_at IS NULL ORDER BY id DESC LIMIT ?`, limit);
}
export const reviewCount = async (db: ADb): Promise<number> =>
  (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_review WHERE seen_at IS NULL'))?.n ?? 0;

/** Owner choice popup resolution: keep live value or take other device's; taking it journals so choice syncs. */
export async function resolveReviewChoice(db: ADb, id: number, choice: 'kept' | 'lost'): Promise<{ resolved: true }> {
  const r = await db.get<{ tbl: string; local_id: number | null; column_name: string | null; lost_value: string | null; seen_at: string | null }>(
    'SELECT tbl, local_id, column_name, lost_value, seen_at FROM sync_review WHERE id = ?', id);
  if (!r) throw new Error('REVIEW_NOT_FOUND');
  if (r.seen_at) return { resolved: true };
  if (choice === 'lost' && r.local_id && r.column_name && /^[a-z_]+$/.test(r.column_name) && /^[a-z_]+$/.test(r.tbl)) {
    let v: unknown = r.lost_value;
    try { v = r.lost_value === null ? null : JSON.parse(r.lost_value); } catch { v = r.lost_value; }
    await db.run(`UPDATE "${r.tbl}" SET "${r.column_name}" = ? WHERE id = ?`, v as never, r.local_id);
  }
  await db.run("UPDATE sync_review SET seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", id);
  return { resolved: true };
}

export async function markReviewSeen(db: ADb): Promise<number> {
  return (await db.run("UPDATE sync_review SET seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE seen_at IS NULL")).changes;
}

/** Provenance of the value a field currently holds. accepted_at NULL = written here, not yet accepted by Firestore. */
export async function setFieldState(db: ADb, tbl: string, localId: number, columns: string[], author: string, seq: number, acceptedAt: string | null): Promise<void> {
  for (const column of columns) {
    await db.run(
      `INSERT INTO sync_field_state (tbl, local_id, column_name, author, seq, accepted_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(tbl, local_id, column_name) DO UPDATE SET author = excluded.author, seq = excluded.seq, accepted_at = excluded.accepted_at`,
      tbl, localId, column, author, seq, acceptedAt);
  }
}
async function fieldState(db: ADb, tbl: string, localId: number, column: string): Promise<{ author: string; seq: number; accepted_at: string | null } | undefined> {
  return await db.get('SELECT author, seq, accepted_at FROM sync_field_state WHERE tbl = ? AND local_id = ? AND column_name = ?', tbl, localId, column);
}

export async function holdRejected(db: ADb, a: { tbl: MergeTable; remoteId: number; peer?: string | null; row: Row; message: string }): Promise<string> {
  // The friendly sentence is what the owner reads; the database's own words are kept beside it, because «a required field
  // is empty» without the column name is what made a whole night of guessing possible.
  const friendly = rejectionDetail({ tbl: a.tbl, peer: a.peer ?? null, row: a.row, message: a.message });
  const detail = a.message && !friendly.includes(a.message) ? `${friendly} [${a.message}]` : friendly;
  await db.run(
    `INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, peer, detail, local_row, remote_row)
     VALUES (?, ?, 0, 'rejected', ?, ?, NULL, ?)
     ON CONFLICT(tbl, remote_id) DO UPDATE SET local_id = 0, reason = 'rejected', peer = excluded.peer, detail = excluded.detail,
       local_row = NULL, remote_row = excluded.remote_row, at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolved_at = NULL, resolution = NULL`,
    a.tbl, a.remoteId, a.peer ?? null, detail, JSON.stringify(a.row));
  return detail;
}

/**
 * A row both devices changed, with nothing to order the two versions: neither change has been accepted by Firestore yet.
 * The row is filed as a question and the live row is left exactly as it is, so the owner decides — never the merge.
 * This is the window DV-0156 reported: his edit was replaced by the other device's with no question on screen.
 */
export async function fileChangedHere(db: ADb, a: {
  tbl: MergeTable; remoteId: number; localId: number; peer: string | null; local: Row; remote: Row;
}): Promise<void> {
  // The question carries only what he typed. A DERIVED column is this device's own arithmetic (quantity, paid_amount),
  // not an opinion, so it is not filed and cannot be stamped over by an answer.
  const computed = new Set<string>(DERIVED[a.tbl] ?? []);
  const typed = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([k]) => !computed.has(k)));
  a = { ...a, local: typed(a.local), remote: typed(a.remote) };
  await db.run(
    `INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, peer, local_row, remote_row)
     VALUES (?, ?, ?, 'changed-here', ?, ?, ?)
     ON CONFLICT(tbl, remote_id) DO UPDATE SET local_id = excluded.local_id, reason = 'changed-here', peer = excluded.peer,
       local_row = excluded.local_row, remote_row = excluded.remote_row, at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
       resolved_at = NULL, resolution = NULL
     WHERE sync_conflict.resolved_at IS NULL
        OR sync_conflict.local_row IS NOT excluded.local_row
        OR sync_conflict.remote_row IS NOT excluded.remote_row`,
    a.tbl, a.remoteId, a.localId, a.peer, JSON.stringify(a.local), JSON.stringify(a.remote));
}

/**
 * A question this device asked is settled once the two versions agree on the field he was asked about — because he
 * answered it on the other device, or that device took his version. A question nobody can act on is noise.
 */
async function settleAgreedQuestion(db: ADb, tbl: string, remoteId: number, now: Row, incoming: Row): Promise<void> {
  const q = await db.get<{ id: number; local_row: string | null; remote_row: string }>(
    `SELECT id, local_row, remote_row FROM sync_conflict
      WHERE tbl = ? AND remote_id = ? AND reason = 'changed-here' AND resolved_at IS NULL LIMIT 1`, tbl, remoteId);
  if (!q) return;
  let asked: Row = {}; let came: Row = {};
  try { asked = q.local_row ? JSON.parse(q.local_row) as Row : {}; } catch { asked = {}; }
  try { came = JSON.parse(q.remote_row) as Row; } catch { came = {}; }
  const cols = [...new Set([...Object.keys(asked), ...Object.keys(came)])]
    .filter((k) => isContentColumn(tbl, k) && !sameValue(asked[k], came[k]))
    .filter((k) => k in incoming);
  if (!cols.length || !cols.every((k) => sameValue(now[k], incoming[k]))) return;
  await db.run(`UPDATE sync_conflict SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = 'remote' WHERE id = ?`, q.id);
}

/**
 * A delivery this device already recorded was not undone by an arriving row. The delivery stands, and he is told in a
 * sentence he can read — never a silent line in a log he never opens.
 */
export async function reportHeldDelivery(db: ADb, a: { remoteId: number; peer: string | null; row: Row }): Promise<string> {
  const code = String(a.row.device_code ?? '');
  const detail = `وصل تسليم أقدم من ${deviceWord(a.peer)}${code ? ` للطلب ${code}` : ''}، والتسليم المسجل هنا محفوظ ولم يُلغَ.`;
  await db.run(
    `INSERT INTO sync_report (tbl, remote_id, peer, detail) VALUES ('repairs', ?, ?, ?)
     ON CONFLICT(tbl, remote_id) DO UPDATE SET peer = excluded.peer, detail = excluded.detail,
       at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), seen_at = NULL`,
    a.remoteId, a.peer, detail);
  return detail;
}

/** True when every content column of a row holds nothing: a seeded placeholder, not the owner's data. */
function emptyRow(row: Row, tbl: string): boolean {
  const derived = new Set<string>(DERIVED[tbl as MergeTable] ?? []);
  for (const [k, v] of Object.entries(row)) {
    if (k === 'id' || k.startsWith('__') || derived.has(k) || !isContentColumn(tbl, k)) continue;
    if (!(v === null || v === undefined || v === '' || v === 0 || v === false)) return false;
  }
  return true;
}

/**
 * The journal is written by triggers that stay silent while `applying` is up, so a process killed mid-apply leaves a
 * window in which rows are recorded with no journal entry — invisible to sync for ever, because nothing else carries a
 * local row (the computer publishes snapshots, the phone never does). This closes that hole from the other side: any
 * synced row whose agreed snapshot does not match what it holds now, or that was never agreed at all, is journaled
 * again. Idempotent: a row with a pending entry is skipped, so running it twice journals nothing twice.
 */
export async function sweepUnjournaled(db: ADb, limit = 500): Promise<{ journaled: number; scanned: number }> {
  let journaled = 0, scanned = 0;
  for (const tbl of MERGE_ORDER) {
    if (journaled >= limit) break;
    const rows = await db.all<Row>(`SELECT * FROM ${quote(tbl)} ORDER BY id`);
    const agreed = new Map<number, string>();
    for (const r of await db.all<{ local_id: number; snapshot: string }>('SELECT local_id, snapshot FROM sync_row WHERE tbl = ?', tbl)) agreed.set(Number(r.local_id), r.snapshot);
    const pending = new Set<number>();
    for (const r of await db.all<{ row_id: number }>(
      'SELECT row_id FROM change_log WHERE tbl = ? AND superseded_at IS NULL AND (sent_at IS NULL OR acked_at IS NULL)', tbl)) pending.add(Number(r.row_id));
    for (const row of rows) {
      scanned++;
      const id = Number(row.id);
      if (pending.has(id)) continue;
      const before = agreed.get(id);
      // Two writers keep a baseline: the send path without the table, the merge with it (which drops derived columns).
      // A row is agreed when it matches EITHER form, so the sweep never re-sends a row just for how its baseline was written.
      if (before !== undefined && (before === snapshotOf(row, tbl) || before === snapshotOf(row))) continue;
      // A row this device never agreed AND that holds nothing is not an edit: it is the empty row the schema seeds
      // (the shop's own details start blank on every install). Publishing it told the computer every blank field was a
      // change to zero. His words: «التطبيق كان فاضي المفروض ده ميرحش للكومبيوتر كتعارض». Absence is not a change.
      if (before === undefined && emptyRow(row, tbl)) continue;
      // The schema's own seed rows are on every device by construction (the nine system categories): a device that has
      // never agreed them has nothing to say about them, and publishing them on day one is nine changes he never made.
      if (before === undefined && tbl === 'categories' && Number(row.is_system) === 1) continue;
      await db.run("INSERT INTO change_log (tbl, row_id, op, actor) VALUES (?, ?, ?, 'sync-sweep')", tbl, id, before === undefined ? 'insert' : 'update');
      journaled++;
      if (journaled >= limit) break;
    }
  }
  return { journaled, scanned };
}

export async function reportReturnedMovement(db: ADb, a: { remoteId: number; peer: string | null; row: Row; balance: number | null }): Promise<string> {
  const qty = Number(a.row.change_qty ?? 0);
  const item = a.row.item_id === undefined ? '' : (await db.get<{ name: string }>('SELECT name FROM items WHERE id = ?', Number(a.row.item_id)))?.name ?? '';
  const detail = `حركة مخزون ${qty > 0 ? '+' : ''}${qty}${item ? ` على «${item}»` : ''} واردة من ${deviceWord(a.peer)}، والرصيد هنا ${a.balance ?? 0}: لم تُطبق، ولن يتغير الرصيد.`;
  await db.run(
    `INSERT INTO sync_report (tbl, remote_id, peer, detail) VALUES ('stock_movements', ?, ?, ?)
     ON CONFLICT(tbl, remote_id) DO UPDATE SET peer = excluded.peer, detail = excluded.detail, at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), seen_at = NULL`,
    a.remoteId, a.peer, detail);
  return detail;
}

export async function reportLostCount(db: ADb, a: { remoteId: number; peer: string | null; row: Row; book: number }): Promise<string> {
  const counted = Number(a.row.counted_qty ?? 0);
  const whenCounted = Number(a.row.book_qty ?? 0);
  const item = a.row.item_id === undefined ? '' : (await db.get<{ name: string }>('SELECT name FROM items WHERE id = ?', Number(a.row.item_id)))?.name ?? '';
  const detail = `جرد${item ? ` «${item}»` : ''} وارد من ${deviceWord(a.peer)}: العدد ${counted} وكان الرصيد ${whenCounted}، والرصيد هنا الآن ${a.book} — لن يُطبق الجرد ولن يتغير الرصيد.`;
  await db.run(
    `INSERT INTO sync_report (tbl, remote_id, peer, detail) VALUES ('stock_movements', ?, ?, ?)
     ON CONFLICT(tbl, remote_id) DO UPDATE SET peer = excluded.peer, detail = excluded.detail, at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), seen_at = NULL`,
    a.remoteId, a.peer, detail);
  return detail;
}

/** Everything one device has, ready to hand to the other, each row with its uid and the uids it references. */
export async function bundleFrom(db: ADb, from: string): Promise<MergeBundle> {
  const { attachRefUids } = await import('./refUids');
  const rows: Partial<Record<MergeTable, Row[]>> = {};
  for (const tbl of MERGE_ORDER) {
    const list = await db.all<Row>(
      `SELECT t.*, (SELECT u.uid FROM sync_uid u WHERE u.tbl = ? AND u.local_id = t.id) AS __uid FROM ${quote(tbl)} t`,
      tbl);
    for (const row of list) await attachRefUids(db, tbl, row);
    rows[tbl] = list;
  }
  return { from, rows };
}

async function baselineOf(db: ADb, tbl: string, localId: number): Promise<Record<string, unknown> | null> {
  const stored = await db.get<{ snapshot: string }>('SELECT snapshot FROM sync_row WHERE tbl = ? AND local_id = ?', tbl, localId);
  return stored ? agreedValues(stored.snapshot) : null;
}

async function setBaseline(db: ADb, tbl: string, localId: number, row: Row): Promise<void> {
  await db.run(
    `INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?)
     ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    tbl, localId, snapshotOf(row, tbl));
}

/**
 * A hard delete arriving from the other device is a tombstone like any other: it wins over a concurrent local
 * edit, and that edit is kept in the review log. Ledger rows are never erased by sync at all.
 */
export async function applyRemoteDelete(
  db: ADb, tbl: MergeTable, remoteId: number, localId: number | null,
  meta: ChangeMeta & { from?: string } = {},
): Promise<'applied' | 'reviewed' | 'nothing'> {
  if (localId === null) return 'nothing';
  const current = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, localId);
  if (!current) return 'nothing';
  if (!('deleted_at' in current)) return 'nothing';        // a singleton is never deleted
  if (current.deleted_at !== null && current.deleted_at !== undefined) return 'nothing';
  const uid = (await db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', tbl, localId))?.uid ?? null;
  if (LEDGER_TABLES.has(tbl)) {
    await logReview(db, {
      tbl, uid, localId, reason: 'ledger-erase', kept: current, lost: '(delete)',
      keptAuthor: null, lostAuthor: meta.__author ?? meta.from ?? null, changeId: meta.__changeId ?? null,
    });
    return 'reviewed';
  }
  // The state this device agreed with the peer, not the handful of columns a partial delete happened to carry:
  // a local edit to a column the document never mentioned is still an edit that must be kept in the review log.
  const base: Record<string, unknown> | null = await baselineOf(db, tbl, localId)
    ?? (meta.__base?.fields ? { ...meta.__base.fields } : null);
  if (base) {
    // Base reference values travel as uids; translate them to this device's ids before comparing/reverting,
    // otherwise a hard delete of a row with references tries to write a uid into a foreign-key column.
    for (const fk of await foreignKeys(db, tbl)) {
      if (typeof base[fk.column] === 'string' && base[fk.column]) {
        const mapped = await db.get<{ local_id: number }>('SELECT local_id FROM sync_uid WHERE tbl = ? AND uid = ?', fk.target, base[fk.column] as string);
        if (mapped) base[fk.column] = mapped.local_id;
      }
    }
    const poly = POLYMORPHIC[tbl];
    if (poly && typeof base.ref_id === 'string' && base.ref_id) {
      const target = poly.tables[String(current[poly.typeColumn] ?? '')];
      if (target) {
        const mapped = await db.get<{ local_id: number }>('SELECT local_id FROM sync_uid WHERE tbl = ? AND uid = ?', target, base.ref_id as string);
        if (mapped) base.ref_id = mapped.local_id;
      }
    }
  }
  const concurrent = base
    ? Object.keys(current).filter((k) => isContentColumn(tbl, k) && k in base && !sameValue(current[k], base[k]))
    : [];
  let reviewed = false;
  await withJournalPaused(db, async () => {
    const revert = concurrent.map((k) => `${quote(k)} = ?`).join(', ');
    await db.run(`UPDATE ${quote(tbl)} SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')${revert ? `, ${revert}` : ''} WHERE id = ? AND deleted_at IS NULL`,
      ...(base ? concurrent.map((k) => base[k] as never) : []), localId);
    const gone = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, localId);
    if (gone) await setBaseline(db, tbl, localId, gone);
    await setFieldState(db, tbl, localId, ['deleted_at'], meta.__author ?? meta.from ?? 'peer', meta.__seq ?? 0, meta.__acceptedAt ?? null);
    if (concurrent.length) {
      reviewed = true;
      await logReview(db, {
        tbl, uid, localId, reason: 'delete-vs-edit', kept: '(deleted)',
        lost: Object.fromEntries(concurrent.map((k) => [k, current[k] ?? null])),
        keptAuthor: meta.__author ?? meta.from ?? null, lostAuthor: null, changeId: meta.__changeId ?? null,
      });
    }
  });
  return reviewed ? 'reviewed' : 'applied';
}

const keptDelivery = (current: Row, values: Row): boolean =>
  !!current.delivered_at && (values.delivered_at === null || values.delivered_at === undefined || values.delivered_at === ''
    || values.status !== 'delivered'
    || values.delivered_at !== current.delivered_at);

export const SUSPECT_WINDOW_MINUTES = 30;

async function noteSuspectDuplicate(db: ADb, tbl: string, localId: number, values: Row): Promise<void> {
  const amount = Number(values.amount ?? 0);
  const at = typeof values.paid_at === 'string' ? values.paid_at : '';
  if (!amount || !at) return;
  const parentCol = tbl === 'repair_payments' ? 'repair_id' : 'supplier_id';
  const hasDeleted = (await db.all<{ name: string }>(`PRAGMA table_info("${tbl}")`)).some((c) => c.name === 'deleted_at');
  const other = await db.get<{ id: number; paid_at: string }>(
    `SELECT id, paid_at FROM "${tbl}"
      WHERE ${parentCol} IS ? AND amount IS ? AND id <> ?${hasDeleted ? ' AND deleted_at IS NULL' : ''}
        AND ABS(julianday(paid_at) - julianday(?)) <= (? / 1440.0)
      ORDER BY ABS(julianday(paid_at) - julianday(?)) LIMIT 1`,
    values[parentCol] as never, amount, localId, at, SUSPECT_WINDOW_MINUTES, at);
  if (!other) return;
  const [a, b] = other.paid_at <= at ? [other.paid_at, at] : [at, other.paid_at];
  await db.run(
    `INSERT INTO sync_suspect (tbl, local_id, other_id, amount, a_at, b_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(tbl, local_id, other_id) DO NOTHING`, tbl, other.id, localId, amount, a, b);
}

/**
 * A row whose parent is already on this device applies, whatever is in question on that parent.
 *
 * It used to wait in sync_deferred while any sync_conflict was open on the parent, which parked every payment of a
 * repair whose note was disputed: the money was real, the repair existed, and the row sat invisible on the phone
 * while the shop read a smaller total. A question is about a field; a movement is an event that already happened.
 * The only thing that may hold a row now is a parent that has NOT arrived (sync_waiting), which resolves itself.
 * `sync_deferred` is kept so rows an older build parked are still drained.
 */
export async function drainDeferred(db: ADb, parentTbl: string, parentLocalId: number): Promise<MergeResult | null> {
  const waiting = await db.all<{ tbl: string; row: string }>(
    'SELECT tbl, row FROM sync_deferred WHERE parent_tbl = ? AND parent_local_id = ? ORDER BY id', parentTbl, parentLocalId);
  if (!waiting.length) return null;
  const rows: Partial<Record<MergeTable, Row[]>> = {};
  for (const w of waiting) {
    const tbl = w.tbl as MergeTable;
    (rows[tbl] ??= []).push(JSON.parse(w.row) as Row);
  }
  // Apply first, then clear: a throw leaves the parked rows where they are instead of dropping them.
  const out = await applyMergeBundle(db, { from: 'deferred', rows });
  await db.run('DELETE FROM sync_deferred WHERE parent_tbl = ? AND parent_local_id = ?', parentTbl, parentLocalId);
  return out;
}

export async function applyMergeBundle(db: ADb, bundle: MergeBundle, options: MergeOptions = {}): Promise<MergeResult> {
  const result: MergeResult = {
    inserted: {}, updated: {}, deduped: {}, unchanged: 0, conflicts: [], skipped: [], deferred: [], rejected: [], reviewed: 0,
  };
  const touched = new Map<string, Set<number>>();
  const map = new Map<string, Map<number, number>>();

  const refUid = (remote: Row, key: string): string | undefined => {
    const refs = (remote as Row & ChangeMeta).__refs;
    const uid = refs && typeof refs === 'object' ? refs[key] : undefined;
    return typeof uid === 'string' && uid ? uid : undefined;
  };
  /**
   * The row this device holds under a uid the OTHER device uses for it.
   *
   * Two identities are consulted: this device's own uid for the row, and — when the same record was created on both
   * devices and recognised once — the uid the peer calls it (056_sync_uid_peer). Without the second name, every
   * later document from that peer which points at the row by uid named a row this device could not resolve, and the
   * money that referenced it was parked instead of landing.
   */
  const lookupUid = async (tbl: string, uid: string | undefined): Promise<number | undefined> => {
    if (!uid) return undefined;
    const row = await db.get<{ local_id: number }>('SELECT local_id FROM sync_uid WHERE tbl = ? AND uid = ?', tbl, uid)
      ?? await db.get<{ local_id: number }>('SELECT local_id FROM sync_uid_peer WHERE tbl = ? AND uid = ?', tbl, uid).catch(() => undefined);
    return row?.local_id;
  };
  /** Remember the peer's uid for a row this device already holds, so the same record answers to both names. */
  const rememberPeerUid = async (tbl: string, uid: string | undefined, localId: number): Promise<void> => {
    if (!uid) return;
    const own = (await db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', tbl, localId))?.uid;
    if (own === uid) return; // the same name already
    const taken = await db.get<{ local_id: number }>('SELECT local_id FROM sync_uid_peer WHERE tbl = ? AND uid = ?', tbl, uid).catch(() => undefined);
    if (taken && taken.local_id !== localId) return; // that name belongs to another row; never steal it
    await db.run('INSERT INTO sync_uid_peer (tbl, uid, local_id) VALUES (?, ?, ?) ON CONFLICT(tbl, uid) DO UPDATE SET local_id = excluded.local_id',
      tbl, uid, localId).catch(() => undefined);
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
    // A numeric remote id can be reused by a later journal for a different row
    // (different uid). The latest uid-checked mapping wins; sync_alias keeps
    // the translation, id_map's one-primary-per-local unique index must not
    // resurrect the stale target on the next lookup.
    await db.run('DELETE FROM id_map WHERE tbl = ? AND local_id = ? AND remote_id <> ?', tbl, localId, remoteId);
    await db.run(`INSERT INTO id_map (tbl, remote_id, local_id) VALUES (?, ?, ?)
                  ON CONFLICT(tbl, remote_id) DO UPDATE SET local_id = excluded.local_id`, tbl, remoteId, localId);
    await db.run('INSERT OR REPLACE INTO sync_alias (tbl, remote_id, local_id) VALUES (?, ?, ?)', tbl, remoteId, localId);
  };
  const lookupChecked = async (tbl: string, remoteId: number, uid?: string): Promise<number | undefined> => {
    const candidate = await lookup(tbl, remoteId);
    if (candidate === undefined || !uid) return candidate;
    const candidateUid = (await db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', tbl, candidate))?.uid;
    if (!candidateUid || candidateUid === uid) return candidate;
    // Stale alias from an earlier journal: same number, different row. Never
    // fold a new movement into the old row; drop the stale translation.
    map.get(tbl)?.delete(remoteId);
    await db.run('DELETE FROM id_map WHERE tbl = ? AND remote_id = ?', tbl, remoteId);
    await db.run('DELETE FROM sync_alias WHERE tbl = ? AND remote_id = ?', tbl, remoteId);
    return undefined;
  };
  const touch = (tbl: string, localId: number): void => {
    if (!touched.has(tbl)) touched.set(tbl, new Set());
    touched.get(tbl)!.add(localId);
  };

  // Balance-bearing ledger rows apply inflows first: items.quantity carries
  // CHECK (quantity >= 0), so a usage movement staged (uid order) before its
  // purchase aborted the snapshot the same way the profit guard did. Final
  // derived balances are order-independent; only the intermediate state is not.
  for (const tbl of ['stock_movements', 'profit_transactions', 'capital_transactions'] as const) {
    const rows = bundle.rows[tbl];
    if (rows?.length) {
      const delta = (r: Row): number => Number(tbl === 'stock_movements' ? r.change_qty ?? 0 : r.amount ?? 0);
      bundle.rows[tbl] = [...rows].sort((a, b) => Number(delta(b) > 0) - Number(delta(a) > 0));
    }
  }

  return txFor(db).run(async () => {
    try {
      await withBalanceGuardsLifted(db, () => withJournalPaused(db, async () => {
        if (bundle.from !== 'deferred') {
          const waiting = await db.all<{ tbl: string; remote_id: number; row: string }>('SELECT tbl, remote_id, row FROM sync_waiting WHERE closed_at IS NULL ORDER BY id');
          for (const w of waiting) {
            if (options.skipWaiting?.has(`${w.tbl}:${w.remote_id}`)) continue;
            const tbl = w.tbl as MergeTable;
            if (!MERGE_ORDER.includes(tbl)) continue;
            const rows = (bundle.rows[tbl] ??= []);
            if (rows.some((r) => Number(r.id) === Number(w.remote_id))) continue;
            rows.push(JSON.parse(w.row) as Row);
          }
        }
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
              const meta = remote as Row & ChangeMeta;
              const author = meta.__author ?? bundle.from;
              const seq = meta.__seq ?? 0;
              const acceptedAt = meta.__acceptedAt ?? null;

              // translate every reference to a local id; a reference we have not seen yet blocks the row (it waits)
              const values: Row = {};
              let missing: string | undefined;
              for (const [key, value] of Object.entries(remote)) {
                if (key === 'id' || key.startsWith('__') || !cols.has(key) || DERIVED[tbl]?.includes(key)) continue;
                const fk = fks.find((f) => f.column === key);
                if (fk && value !== null) {
                  const ruid = refUid(remote, key);
                  // A reference is resolved by the uid it carries, and — when this device does not know that uid —
                  // by the numeric translation it already holds for that peer row. Parking the row on the uid alone
                  // is what left supplier invoices, payments and allocations unapplied forever on the computer while
                  // the phone showed them: the same supplier existed on both devices under two uids, the parent row
                  // was omitted from the packet because its journal entry had already been acked, and the numeric
                  // translation that WAS on file was never consulted.
                  let mapped = ruid ? await lookupUid(fk.target, ruid) : await lookup(fk.target, Number(value));
                  // A uid this device knows of but has no local row for answers with nothing: treat it as unknown, so the
                  // numeric translation is tried and, failing that, the row waits instead of writing a NULL mapping.
                  if (mapped === null) mapped = undefined;
                  if (mapped === undefined && ruid) mapped = await lookup(fk.target, Number(value));
                  if (mapped === null) mapped = undefined;
                  if (mapped === undefined) { missing = key; break; }
                  await remember(fk.target, Number(value), mapped);
                  await rememberPeerUid(fk.target, ruid, mapped);
                  values[key] = mapped;
                } else if (poly && key === 'ref_id' && value !== null) {
                  const target = poly.tables[String(remote[poly.typeColumn] ?? '')];
                  const ruid = refUid(remote, 'ref_id');
                  let mapped = target ? (ruid ? await lookupUid(target, ruid) : await lookup(target, Number(value))) : undefined;
                  if (mapped === null) mapped = undefined;
                  if (mapped === undefined && target && ruid) mapped = await lookup(target, Number(value));
                  if (mapped === null) mapped = undefined;
                  if (mapped === undefined) { missing = key; break; }
                  if (target) { await remember(target, Number(value), mapped); await rememberPeerUid(target, ruid, mapped); }
                  values[key] = mapped;
                } else values[key] = value;
              }
              try {
                const remoteDeleted = values.deleted_at !== undefined && values.deleted_at !== null && values.deleted_at !== '';
                if (!remoteDeleted) delete values.deleted_at;
                if (missing) {
                  if (pass < 2) { deferred++; continue; }
                  await db.run(
                    `INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)
                     ON CONFLICT(tbl, remote_id) DO UPDATE SET column_name = excluded.column_name, peer = excluded.peer,
                       row = excluded.row, tries = sync_waiting.tries + 1,
                       closed_at = NULL, closed_reason = NULL`,
                    tbl, remoteId, missing, bundle.from ?? null, JSON.stringify({ ...remote, __tbl: tbl }));
                  (result.waiting ??= []).push({ tbl, remoteId, column: missing });
                  continue;
                }

                if (tbl === 'stock_movements' && values.counted_qty !== undefined && values.counted_qty !== null) {
                  const book = values.item_id === undefined ? null : (await db.get<{ quantity: number }>('SELECT quantity FROM items WHERE id = ?', Number(values.item_id)))?.quantity ?? null;
                  if (book !== null && Number(values.book_qty) !== book) {
                    const detail = await reportLostCount(db, { remoteId, peer: bundle.from ?? null, row: values, book });
                    result.rejected!.push({ tbl, remoteId, why: detail });
                    continue;
                  }
                }

                const uid = typeof meta.__uid === 'string' && meta.__uid ? meta.__uid : undefined;
                const byUid = uid ? await lookupUid(tbl, uid) : undefined;
                if (byUid) await remember(tbl, remoteId, byUid);
                let known = byUid ?? await lookupChecked(tbl, remoteId, uid);
                if (known !== undefined) await rememberPeerUid(tbl, uid, known);
                if (known === undefined && SINGLETON[tbl] !== undefined) {
                  const single = await db.get<{ id: number }>(`SELECT id FROM ${quote(tbl)} WHERE id = ?`, SINGLETON[tbl] as number);
                  if (single) {
                    await remember(tbl, remoteId, single.id);
                    known = single.id;
                    // The seeded copy adopts the arriving uid, exactly as the natural-key branch below does: both
                    // devices name the row the same from now on. Without this the phone kept its own name for the one
                    // row every device creates for itself, and the digest it computes over that name could never match
                    // the one the computer published - `refetch:shop_profile` for ever, so never verified, so never
                    // acked, so the control stayed bootstrapping and every change document was refused.
                    const ownOld = (await db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', tbl, single.id))?.uid;
                    if (uid) {
                      await db.run('INSERT INTO sync_uid (tbl, local_id, uid) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET uid = excluded.uid',
                        tbl, single.id, uid);
                      if (ownOld && ownOld !== uid) await rememberPeerUid(tbl, ownOld, single.id);
                    }
                  }
                }
                if (known === undefined) {
                  const natural = NATURAL_KEY[tbl];
                  const value = natural ? values[natural] : undefined;
                  if (natural && value !== undefined && value !== null) {
                    const same = await db.get<{ id: number }>(`SELECT id FROM ${quote(tbl)} WHERE ${quote(natural)} = ?`, value as never);
                    if (same) {
                      await remember(tbl, remoteId, same.id);
                      known = same.id;
                      // the seeded copy adopts the arriving uid, so both devices name the row the same from now on
                      if (uid) {
                        await db.run('INSERT INTO sync_uid (tbl, local_id, uid) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET uid = excluded.uid',
                          tbl, same.id, uid);
                      }
                    }
                  }
                }

                // The schema's own unique key is an identity too. An allocation names one payment and one purchase and
                // the table allows exactly one row for that pair; a second delivery of the same allocation (the recovery
                // re-sends it under a new seq) must adopt the row that is already there, not throw UNIQUE and be lost.
                if (known === undefined && tbl === 'supplier_payment_allocations'
                    && values.payment_id !== undefined && values.purchase_id !== undefined) {
                  const pair = await db.get<{ id: number; amount: number }>(
                    'SELECT id, amount FROM supplier_payment_allocations WHERE payment_id = ? AND purchase_id = ?',
                    values.payment_id as never, values.purchase_id as never).catch(() => undefined);
                  if (pair) {
                    await remember(tbl, remoteId, pair.id);
                    await rememberPeerUid(tbl, uid, pair.id);
                    known = pair.id;
                  }
                }

                if (known === undefined && meta.__partial) {
                  // Changed-fields only for a row this device does not hold:
                  // wait for a full copy/reconcile instead of inserting a shell.
                  await db.run(
                    `INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)
                     ON CONFLICT(tbl, remote_id) DO UPDATE SET column_name = excluded.column_name, peer = excluded.peer,
                       row = excluded.row, tries = sync_waiting.tries + 1,
                       closed_at = NULL, closed_reason = NULL`,
                    tbl, remoteId, 'partial', bundle.from ?? null, JSON.stringify({ ...remote, __tbl: tbl }));
                  (result.waiting ??= []).push({ tbl, remoteId, column: 'partial' });
                  continue;
                }
                if (known === undefined) {
                  // STEP 3: an accounting row arrives only with its identity. A movement that reaches this device with
                  // no uid has no way to be recognised on the next pass, so it would be inserted again and again and the
                  // totals would drift — the «مدفوعة تتحسب مرتين» the owner lived through. It is refused and filed, never
                  // invented here: the sender must say which movement this is.
                  if (ACCOUNTING_TABLES.has(tbl) && !uid && meta.__changeId) {
                    await holdRejected(db, { tbl: tbl as MergeTable, remoteId, peer: bundle.from ?? null, row: values,
                      message: 'صف حسابي وصل بلا معرّف، فما ينفعش نعرف إنه نفس الحركة لو رجع تاني.' });
                    (result.rejected ??= []).push({ tbl, remoteId, why: 'an accounting row arrived without an identity' });
                    continue;
                  }
                  // A new row. Ledger rows are identified by uid alone: an identical amount at the same minute is a
                  // second real movement and lands as its own row.
                  if (tbl === 'repairs') {
                    const recorded = Number(remote.code_number ?? String(remote.device_code ?? '').slice(3)) || null;
                    values.code_number = recorded;
                    const taken = async (col: string, v: unknown): Promise<boolean> =>
                      (await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM repairs WHERE ${col} = ?`, v as never))!.n > 0;
                    const nextSeq = async (name: string): Promise<number> =>
                      ((await db.get<{ value: number }>('UPDATE sequences SET value = value + 1 WHERE name = ? RETURNING value', name))!).value;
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
                  const info = await db.run(`INSERT INTO ${quote(tbl)} (${keys.map(quote).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => values[k] as never));
                  const localId = Number(info.lastId);
                  await remember(tbl, remoteId, localId);
                  await db.run(
                    'INSERT INTO sync_uid (tbl, local_id, uid) SELECT ?, ?, COALESCE(?, lower(hex(randomblob(16)))) ON CONFLICT(tbl, local_id) DO UPDATE SET uid = excluded.uid',
                    tbl, localId, uid ?? null);
                  const inserted = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, localId);
                  if (inserted) await setBaseline(db, tbl, localId, inserted);
                  await setFieldState(db, tbl, localId,
                    Object.keys(values).filter((k) => isContentColumn(tbl, k) || k === 'deleted_at'), author, seq, acceptedAt);
                  await db.run(`UPDATE sync_conflict SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = 'remote'
                                WHERE tbl = ? AND resolved_at IS NULL AND (remote_id = ? OR local_id = ?)`, tbl, remoteId, localId);
                  await db.run('DELETE FROM sync_waiting WHERE tbl = ? AND remote_id = ?', tbl, remoteId);
                  // The movement is in: whatever this device once said about it not applying is no longer true.
                  if (tbl === 'stock_movements') await db.run("DELETE FROM sync_report WHERE tbl = 'stock_movements' AND remote_id = ?", remoteId);
                  if (tbl === 'repair_payments' || tbl === 'supplier_payments') await noteSuspectDuplicate(db, tbl, localId, values);
                  await noteRecent(db, tbl, localId, 'insert');
                  result.inserted[tbl] = (result.inserted[tbl] ?? 0) + 1;
                  touch(tbl, localId);
                  continue;
                }

                // ---- a row this device already holds ----
                const current = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, known);
                // Before any branch decides what to do with this arrival: if the field he was asked about now agrees on
                // both sides, the question he answered on the other device is settled here too. This has to happen
                // before the branches below, because an identical row takes one of them and returns early.
                if (current) await settleAgreedQuestion(db, tbl, remoteId, current, values);
                if (!current) { result.skipped.push({ tbl, remoteId, why: 'mapped row is gone' }); continue; }
                const localUid = uid ?? (await db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', tbl, known))?.uid ?? null;

                // A change this device has already applied, arriving again: the duplicate is counted and dropped here,
                // before any tombstone or ledger reasoning can touch the row. The verdict comes from revision.ts — the
                // same decision the standalone proof exercises — read against the provenance this device recorded when
                // it applied the change (sync_field_state, 053): a column carries the author, sequence and acceptance
                // stamp of the change that last wrote it, so a re-send of that exact change is recognisable without a
                // new table.
                if (acceptedAt && typeof seq === 'number' && author && current) {
                  // Narrowed once into plain locals: the closure below loses the narrowing, and a type error here would
                  // only be found by the gate rather than by the proof.
                  const revAt: string = String(acceptedAt);
                  const revSeq: number = Number(seq);
                  const revAuthor: string = String(author);
                  const carried = Object.keys(values).filter((k) => k !== 'deleted_at');
                  // Nothing about this arrival would change the row: it is either a duplicate or a no-op. Only then is
                  // the provenance consulted, so a change that carries a real difference is never short-circuited.
                  const noDifference = carried.every((k) => sameValue(current[k], values[k]));
                  if (carried.length && noDifference) {
                    const marks = await db.all<{ column_name: string; author: string; seq: number; accepted_at: string | null }>(
                      `SELECT column_name, author, seq, accepted_at FROM sync_field_state
                        WHERE tbl = ? AND local_id = ? AND column_name IN (${carried.map(() => '?').join(',')})`,
                      tbl, known, ...carried);
                    const seen = new Map(marks.map((m) => [m.column_name, m]));
                    // Every column whose provenance this device recorded must point at THIS change, and at least one
                    // must: a column still carrying no stamp was never written by a change and cannot prove anything.
                    const stamped = carried.filter((k) => seen.has(k));
                    const all = stamped.length > 0 && stamped.every((k) => {
                      const m = seen.get(k)!;
                      return m.accepted_at === revAt && m.author === revAuthor && Number(m.seq) === revSeq;
                    });
                    if (all) {
                      const held = seen.get(String(stamped[0]))!;
                      const verdict = compareRevision(
                        { at: revAt, seq: revSeq, device: revAuthor },
                        { at: held.accepted_at ?? '', seq: Number(held.seq), device: held.author });
                      if (verdict === 'same') {
                        result.deduped[tbl] = (result.deduped[tbl] ?? 0) + 1;
                        continue;
                      }
                    }
                  }
                }
                const baseline = await baselineOf(db, tbl, known);
                const base: Record<string, unknown> = { ...(meta.__base?.fields ?? baseline ?? {}) };
                // Base reference values travel as the uid of the row they point at (ids are per-device); translate
                // them back to this device's ids so field comparisons compare like with like.
                for (const fk of fks) {
                  if (typeof base[fk.column] === 'string' && base[fk.column]) {
                    base[fk.column] = await lookupUid(fk.target, base[fk.column] as string) ?? base[fk.column];
                  }
                }
                if (poly && typeof base.ref_id === 'string' && base.ref_id) {
                  const target = poly.tables[String(values[poly.typeColumn] ?? current[poly.typeColumn] ?? '')];
                  if (target) base.ref_id = await lookupUid(target, base.ref_id as string) ?? base.ref_id;
                }
                const baseDeleted = meta.__base ? meta.__base.deleted : !!(baseline && baseline.deleted_at);
                const localDeleted = 'deleted_at' in current && current.deleted_at !== null && current.deleted_at !== undefined;
                const contentCols = Object.keys(values).filter((k) => isContentColumn(tbl, k));

                // Ledger rows never change by sync. A differing copy is a rewrite attempt: logged, never applied.
                if (LEDGER_TABLES.has(tbl)) {
                  const differing = contentCols.filter((k) => !sameValue(current[k], values[k]));
                  if (differing.length || remoteDeleted !== localDeleted) {
                    await logReview(db, {
                      tbl, uid: localUid, localId: known, reason: 'ledger-rewrite',
                      kept: Object.fromEntries(differing.map((k) => [k, current[k] ?? null])),
                      lost: Object.fromEntries(differing.map((k) => [k, values[k] ?? null])),
                      keptAuthor: null, lostAuthor: author, changeId: meta.__changeId ?? null,
                    });
                    result.reviewed = (result.reviewed ?? 0) + 1;
                  } else result.unchanged++;
                  continue;
                }

                // Deletes: a versioned tombstone, judged against the base — never against either clock.
                if (remoteDeleted && !localDeleted) {
                  // What changed HERE since the two devices agreed, measured against this device's own agreed baseline.
                  // A tombstone usually travels as a partial change (its reference and deleted_at), so judging by the
                  // columns it carried missed every local edit: the edit stayed in the row and was written into the
                  // baseline as agreed, the two devices then held different bases, and the owner's later deliberate
                  // restore read as a fresh disagreement instead of a restore. `base` is still the fallback for a row
                  // this device never agreed.
                  const agreedBase: Record<string, unknown> = { ...(baseline ?? base) };
                  const concurrent = Object.keys(current)
                    .filter((k) => isContentColumn(tbl, k) && k in agreedBase && !sameValue(current[k], agreedBase[k]));
                  // the tombstone wins and the row returns to its base values, so both devices hold the same deleted
                  // record; the concurrent edit itself is preserved in the review log below, never lost
                  const revert = concurrent.map((k) => `${quote(k)} = ?`).join(', ');
                  await db.run(`UPDATE ${quote(tbl)} SET deleted_at = ?${revert ? `, ${revert}` : ''} WHERE id = ?`,
                    String(values.deleted_at), ...concurrent.map((k) => agreedBase[k] as never), known);
                  if (concurrent.length) {
                    await logReview(db, {
                      tbl, uid: localUid, localId: known, reason: 'delete-vs-edit', kept: '(deleted)',
                      lost: Object.fromEntries(concurrent.map((k) => [k, current[k] ?? null])),
                      keptAuthor: author, lostAuthor: null, changeId: meta.__changeId ?? null,
                    });
                    result.reviewed = (result.reviewed ?? 0) + 1;
                  }
                  await setFieldState(db, tbl, known, ['deleted_at'], author, seq, acceptedAt);
                  const gone = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, known);
                  if (gone) await setBaseline(db, tbl, known, gone);
                  await noteRecent(db, tbl, known, 'update');
                  result.updated[tbl] = (result.updated[tbl] ?? 0) + 1;
                  continue;
                }
                if (localDeleted && !remoteDeleted) {
                  if (!baseDeleted) {
                    // An old copy, or an edit made without seeing the delete: the tombstone stands, the edit is logged.
                    const edited = (meta.__changed ?? contentCols).filter((k) => isContentColumn(tbl, k) && !sameValue(values[k], base[k]));
                    if (edited.length) {
                      await logReview(db, {
                        tbl, uid: localUid, localId: known, reason: 'edit-vs-delete', kept: '(deleted)',
                        lost: Object.fromEntries(edited.map((k) => [k, values[k] ?? null])),
                        keptAuthor: null, lostAuthor: author, changeId: meta.__changeId ?? null,
                      });
                      result.reviewed = (result.reviewed ?? 0) + 1;
                    } else result.unchanged++;
                    // The tombstone is now the agreed state on this device too. Without this, the deleter's own
                    // later deliberate restore would carry a live base and the peer would rightly refuse it as
                    // an edit that never saw the delete — the two devices would diverge.
                    await setBaseline(db, tbl, known, { ...(baseline ?? current), deleted_at: current.deleted_at, id: known });
                    continue;
                  }
                  // The author had seen the tombstone and restored the row on purpose: fall through and apply,
                  // clearing deleted_at with the fields below.
                }
                if (localDeleted && remoteDeleted) { result.unchanged++; continue; }

                if (TOMBSTONE_ONLY_TABLES.has(tbl)) {
                  const differing = contentCols.filter((k) => !sameValue(current[k], values[k]));
                  if (differing.length) {
                    await logReview(db, {
                      tbl, uid: localUid, localId: known, reason: 'ledger-rewrite',
                      kept: Object.fromEntries(differing.map((k) => [k, current[k] ?? null])),
                      lost: Object.fromEntries(differing.map((k) => [k, values[k] ?? null])),
                      keptAuthor: null, lostAuthor: author, changeId: meta.__changeId ?? null,
                    });
                    result.reviewed = (result.reviewed ?? 0) + 1;
                  } else result.unchanged++;
                  continue;
                }

                // Field by field. Only the fields the author changed are candidates; a parent row travelling with a
                // child carries no __changed, so its candidates are the fields that differ from the agreed base —
                // an unchanged parent therefore changes nothing here.
                // An EMPTY list is not a claim that nothing changed: the recovery publisher (firestore.ts) sends a
                // re-sent row as the whole row with `__changed: []`, because a re-send means «this row, all of it».
                // Read as «no fields», it made every recovery arrival apply nothing, which is the six-hour loop: the
                // row came back, the merge reasoned over zero candidates, wrote nothing, and the next pass sent it again.
                const declared = meta.__changed && meta.__changed.length ? meta.__changed : null;
                const candidates = (declared ?? contentCols.filter((k) => !(k in base) || !sameValue(values[k], base[k])))
                  .filter((k) => isContentColumn(tbl, k) && k in values);
                const apply: Row = {};
                const appliedCols: string[] = [];
                const keptCols: string[] = [];
                let filedQuestion = false;
                for (const k of candidates) {
                  if (sameValue(current[k], values[k])) continue;
                  if (tbl === 'repairs' && (k === 'delivered_at' || k === 'status') && keptDelivery(current, { ...current, [k]: values[k] })) {
                    // A delivery TAKEN BACK on the other device is a real change and it travels: both devices must count
                    // the same. It is recognised by its origin — an ordinary change event from the peer (a __changeId),
                    // not a restored snapshot or an older generation, which still may never undo a newer delivery here.
                    if (meta.__changeId && values.status !== 'delivered') {
                      apply[k] = values[k]; appliedCols.push(k); continue;
                    }
                    // Refused: the delivery stands, and it is said out loud instead of being logged where nobody looks.
                    await reportHeldDelivery(db, { remoteId, peer: author, row: values });
                    await logReview(db, {
                      tbl, uid: localUid, localId: known, column: k, reason: 'delivery-stands',
                      kept: current[k] ?? null, lost: values[k] ?? null,
                      keptAuthor: null, lostAuthor: author, changeId: meta.__changeId ?? null,
                    });
                    result.reviewed = (result.reviewed ?? 0) + 1;
                    keptCols.push(k);
                    continue;
                  }
                  // A delivery is an event, not a value to choose between: it happened, so it lands here whatever is
                  // in question on this row or on its parent. Only the older-delivery guard above may refuse it.
                  const incomingDelivered = tbl === 'repairs' && (values.status === 'delivered' || !!values.delivered_at);
                  if (incomingDelivered && (k === 'delivered_at' || k === 'status')) {
                    apply[k] = values[k]; appliedCols.push(k); continue;
                  }
                  const baseKnown = k in base;
                  if (baseKnown && sameValue(current[k], base[k])) {
                    apply[k] = values[k]; appliedCols.push(k); continue;      // untouched here since the base
                  }
                  const state = await fieldState(db, tbl, known, k);
                  const mineAccepted = state?.accepted_at ?? null;
                  // Both devices changed this field. However the two changes are ordered, the merge must not choose one
                  // for him: his edit was replaced by the other device's with no chooser on screen (DV-0156). The row is
                  // held as a question — migration 023's own rule, «held aside instead of being decided for the owner» —
                  // and the live row keeps his value until he answers.
                  if (baseKnown && !sameValue(values[k], base[k])) {
                    if (!filedQuestion) {
                      await fileChangedHere(db, { tbl, remoteId, localId: known, peer: author, local: current, remote: values });
                      filedQuestion = true;
                    }
                    keptCols.push(k);
                    continue;
                  }
                  // A later entry from the same author is sequential ONLY when this row still holds the value that
                  // author left here (the agreed baseline). If the row has moved away from it, someone edited it here
                  // in between, and the arriving edit is a second opinion — which is a question, not a sequence.
                  if (state && state.author === author && seq > state.seq && baseKnown && sameValue(current[k], base[k])) {
                    apply[k] = values[k]; appliedCols.push(k); continue;      // same author, later entry: sequential
                  }
                  if (!baseKnown && !state) {
                    // No agreed base and no provenance (a seeded row meeting its twin): the accepted copy wins.
                    // A local value is only kept in the log when there IS one: a device that never held this row (a
                    // fresh install adopting the shop's own details) has nothing to lose, and logging the absence
                    // filled his screen with one dialog per empty field right after pairing.
                    if (!nothing(current[k])) {
                      await logReview(db, {
                        tbl, uid: localUid, localId: known, column: k, reason: 'same-field',
                        kept: values[k] ?? null, lost: current[k] ?? null,
                        keptAuthor: author, lostAuthor: null, changeId: meta.__changeId ?? null,
                      });
                      result.reviewed = (result.reviewed ?? 0) + 1;
                    }
                    apply[k] = values[k]; appliedCols.push(k); continue;
                  }
                  // Same field, same base, two values: first accepted by Firestore wins on both devices. A local
                  // value Firestore has not accepted yet (accepted_at NULL) loses to one it has.
                  const incomingWins = acceptedAt !== null && (mineAccepted === null || acceptedAt < mineAccepted)
                    || (acceptedAt === null && mineAccepted === null);
                  if (incomingWins) {
                    if (!nothing(current[k])) {
                      await logReview(db, {
                        tbl, uid: localUid, localId: known, column: k, reason: 'same-field',
                        kept: values[k] ?? null, lost: current[k] ?? null,
                        keptAuthor: author, lostAuthor: state?.author ?? null, changeId: meta.__changeId ?? null,
                      });
                      result.reviewed = (result.reviewed ?? 0) + 1;
                    }
                    apply[k] = values[k]; appliedCols.push(k);
                  } else {
                    if (!nothing(values[k])) {
                      await logReview(db, {
                        tbl, uid: localUid, localId: known, column: k, reason: 'same-field',
                        kept: current[k] ?? null, lost: values[k] ?? null,
                        keptAuthor: state?.author ?? null, lostAuthor: author, changeId: meta.__changeId ?? null,
                      });
                      result.reviewed = (result.reviewed ?? 0) + 1;
                    }
                    keptCols.push(k);
                  }
                }
                if (filedQuestion) {
                  // Part of the row is a question, not the whole of it: what is not in dispute still lands (a delivery
                  // above all), and only the disputed fields wait for his answer. The baseline is left exactly as it
                  // was, so the disputed fields stay disputed instead of looking agreed.
                  result.conflicts.push({ tbl, remoteId, localId: known, reason: 'changed-here' });
                  if (appliedCols.length) {
                    await db.run(`UPDATE ${quote(tbl)} SET ${appliedCols.map((k) => `${quote(k)} = ?`).join(', ')} WHERE id = ?`,
                      ...appliedCols.map((k) => apply[k] as never), known);
                    await setFieldState(db, tbl, known, appliedCols, author, seq, acceptedAt);
                    await noteRecent(db, tbl, known, 'update');
                    result.updated[tbl] = (result.updated[tbl] ?? 0) + 1;
                    // The question is re-filed against the row as it stands now, so it asks only about what is still
                    // undecided: the fields that just landed are not part of it.
                    await fileChangedHere(db, { tbl, remoteId, localId: known, peer: author, local: { ...current, ...apply }, remote: values });
                  }
                  continue;
                }
                const restoring = localDeleted && !remoteDeleted && baseDeleted;
                if (appliedCols.length === 0 && !restoring) {
                  // Nothing to write. The baseline still moves to the agreed state: fields this device kept
                  // against a losing arrival are agreed now, so the next sequential edit is judged from the
                  // winner — not re-fought against the stale base.
                  // A row that now agrees on both sides settles the question it raised here: he answered it on the
                  // other device (or the other device took his version), and a question nobody can act on is noise.
                  await settleAgreedQuestion(db, tbl, remoteId, current, values);
                  if (keptCols.length) {
                    const agreedRow: Row = { ...(baseline ?? current), id: known };
                    for (const k of keptCols) agreedRow[k] = current[k];
                    await setBaseline(db, tbl, known, agreedRow);
                  } else if (!meta.__partial && visibleDifference(current, values, tbl).length === 0) await setBaseline(db, tbl, known, current);
                  result.unchanged++;
                  continue;
                }
                const sets = appliedCols.map((k) => `${quote(k)} = ?`);
                if (restoring) sets.push('deleted_at = NULL');
                await db.run(`UPDATE ${quote(tbl)} SET ${sets.join(', ')} WHERE id = ?`,
                  ...appliedCols.map((k) => apply[k] as never), known);
                await setFieldState(db, tbl, known, restoring ? [...appliedCols, 'deleted_at'] : appliedCols, author, seq, acceptedAt);
                // The baseline is the AGREED state: the old baseline with the applied fields folded in. It must not
                // absorb a local edit that has not travelled yet, or that edit would look agreed and never publish.
                const agreedRow: Row = { ...(baseline ?? current), ...apply, id: known };
                for (const k of keptCols) agreedRow[k] = current[k];
                if (restoring) agreedRow.deleted_at = null;
                await setBaseline(db, tbl, known, agreedRow);
                // The row now matches what the other device holds, so the question it raised here is settled: he answered it
                // there (or that device took his version). A question nobody can act on any more is noise on his screen.
                await settleAgreedQuestion(db, tbl, remoteId, { ...current, ...apply }, values);
                await db.run('DELETE FROM sync_waiting WHERE tbl = ? AND remote_id = ?', tbl, remoteId);
                await noteRecent(db, tbl, known, 'update');
                result.updated[tbl] = (result.updated[tbl] ?? 0) + 1;
              } catch (e) {
                if (!isRowRejection(e)) throw e;
                if (tbl === 'stock_movements') {
                  const itemId = values.item_id === undefined ? null : Number(values.item_id);
                  const balance = itemId === null ? null : (await db.get<{ quantity: number }>('SELECT quantity FROM items WHERE id = ?', itemId))?.quantity ?? null;
                  // A movement is a delta, and this device's own cached number must never swallow it. The row it is
                  // missing — the purchase that brought the item in — is on the other device, and the automatic pass
                  // brings it. So the movement is parked against its item and retried by every later merge, instead of
                  // being filed as a row he can only read. Only when the retries run out does it become a report.
                  const parked = await db.get<{ tries: number; at: string | null }>(
                    'SELECT tries, at FROM sync_waiting WHERE tbl = ? AND remote_id = ?', tbl, remoteId);
                  const lastAt = parked?.at ? Date.parse(parked.at) : 0;
                  // This row is never a report: it is a movement waiting for the row that brought the item in, and the
                  // card counts it while it waits. Whatever an older build said about it not applying is no longer true.
                  await db.run("DELETE FROM sync_report WHERE tbl = 'stock_movements' AND remote_id = ?", remoteId);
                  // The count is bookkeeping only (it stops at its ceiling): nothing here decides to stop retrying.
                  const tries = Math.min((parked?.tries ?? 0) + 1, STOCK_BASE_MAX_TRIES);
                  await db.run(
                    `INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row, tries) VALUES (?, ?, 'stock_base', ?, ?, ?)
                     ON CONFLICT(tbl, remote_id) DO UPDATE SET column_name = excluded.column_name, peer = excluded.peer,
                       row = excluded.row, tries = excluded.tries, closed_at = NULL, closed_reason = NULL`,
                    tbl, remoteId, bundle.from ?? null, JSON.stringify({ ...remote, __tbl: tbl }), tries);
                  (result.waiting ??= []).push({ tbl, remoteId, column: 'stock_base' });
                  continue;
                }
                const raw = e instanceof Error ? e.message : String(e);
                const detail = await holdRejected(db, { tbl, remoteId, peer: bundle.from, row: values, message: raw })
                  .catch(() => `${tbl}#${remoteId}: ${raw}`);
                result.rejected!.push({ tbl, remoteId, why: detail });
              }
            }
          }
          if (deferred === 0) break;
        }
        // Rows inserted by this bundle get their baseline re-read once derived columns have settled (a movement in
        // the same bundle changes quantity after the item landed). Updated rows keep the agreed baseline computed
        // above: re-reading the full row would absorb local edits that have not travelled yet.
        for (const [tbl, ids] of touched) {
          for (const id of ids) {
            const row = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, id);
            if (row) await setBaseline(db, tbl, id, row);
          }
        }
      }));
    } finally {
      await db.run('UPDATE sync_state SET applying = 0 WHERE id = 1');
    }
    return result;
  });
}
