/**
 * Rows both devices changed. The merge never picks a side: it files the two versions here, leaves the live row exactly
 * as it was, and the owner resolves each one from a list. A resolution is recorded, so the same row is never asked
 * about twice and the decision stays as evidence.
 */
import type { ADb } from '../database/adb';
import { withJournalPaused } from '../database/changeLog';
import { DERIVED, agreedValues, drainDeferred, isConnectionFailure, snapshotOf, withBalanceGuardsLifted, type Row } from './merge';
import type { MergeTable } from './canonical';
import { rejectionDetail } from './syncWords';
import { sha256Hex } from './sha256';
import { ensureInstance } from './instance';

/**
 * Columns that say when, not what: they never make two versions of a row a conflict.
 * `deleted_at` is here because whether a row is deleted is never a value to choose between — a delete is a notice, and
 * the merge handles it before it ever reaches a question.
 */
const NOT_CONTENT = new Set(['created_at', 'updated_at', 'updated_by', 'snapshot', 'device_code', 'repair_number', 'deleted_at']);

/** Columns this device owns: the storage number behind the sticker code is never taken from the other device. */
const LOCAL_ONLY = new Set(['device_code', 'repair_number', 'deleted_at']);

export interface ConflictField { column: string; local: unknown; remote: unknown }
export interface OpenConflict {
  id: number; tbl: string; remoteId: number; localId: number;
  reason: 'changed-here' | 'missing-reference' | 'rejected';
  at: string; fields: ConflictField[];
  /** The row this device has (null when the incoming row's parent never arrived, or when it was refused outright). */
  localRow: Row | null;
  /** The row as it arrived, ids already translated: what answering «جرّبه تاني» applies. */
  remoteRow: Row | null;
  /** For 'rejected': which device it came from, and why it could not be applied, in his words. */
  peer: string | null;
  detail: string | null;
}

const content = (row: Row | null): Row => {
  const out: Row = {};
  for (const [k, v] of Object.entries(row ?? {})) if (!NOT_CONTENT.has(k)) out[k] = v;
  return out;
};

/** What the two sides disagree about, column by column. Order is stable, so the list reads the same every time. */
export function differingFields(local: Row | null, remote: Row | null, tbl = ''): ConflictField[] {
  // A DERIVED column is computed by each device from the movements it holds, so it is never something to ask him about:
  // quantity and paid_amount would otherwise appear as a question he cannot answer, and answering it would stamp the
  // other device's arithmetic over ours.
  const computed = new Set<string>(DERIVED[tbl as MergeTable] ?? []);
  const a = content(local), b = content(remote);
  // Only the columns the arriving change actually carries. An edit travels as the fields it touched, while the row
  // kept here is whole: comparing the two lists made a one-field edit ask about a dozen columns he never touched
  // (the device type, the parts total, the photo count). What the other device did not send, it did not change.
  const keys = [...new Set(Object.keys(b))].filter((k) => k !== 'id' && !computed.has(k)).sort();
  return keys.filter((k) => String(a[k] ?? '') !== String(b[k] ?? '')).map((k) => ({ column: k, local: a[k] ?? null, remote: b[k] ?? null }));
}

export async function openConflicts(db: ADb, limit = 100): Promise<OpenConflict[]> {
  // L12: the newest page, then put back in the order it was filed, so the list still reads oldest-first inside the page.
  const rows = (await db.all<{ id: number; tbl: string; remote_id: number; local_id: number; reason: OpenConflict['reason']; at: string; local_row: string | null; remote_row: string; peer: string | null; detail: string | null }>(
    'SELECT id, tbl, remote_id, local_id, reason, at, local_row, remote_row, peer, detail FROM sync_conflict WHERE resolved_at IS NULL ORDER BY id DESC LIMIT ?', limit)).reverse();
  const open: OpenConflict[] = [];
  const equal: number[] = [];
  for (const r of rows) {
    const local = r.local_row ? JSON.parse(r.local_row) as Row : null;
    const remote = JSON.parse(r.remote_row) as Row;
    // a refused row has nothing to compare column by column: the sentence says what happened
    const fields = r.reason === 'rejected' ? [] : differingFields(local, remote, r.tbl);
    // A question only exists when the two sides really disagree on a value he would see. One that compares equal was never a
    // question — a timestamp, an id, a null against an empty string — so it is closed here, silently, instead of asking him
    // «فيه حاجتين اتغيروا» about two rows that say the same thing.
    if (r.reason !== 'rejected' && fields.length === 0) { equal.push(r.id); continue; }
    open.push({ id: r.id, tbl: r.tbl, remoteId: r.remote_id, localId: r.local_id, reason: r.reason, at: r.at, localRow: local, remoteRow: remote, peer: r.peer, detail: r.detail, fields });
  }
  if (equal.length) {
    await db.run(`UPDATE sync_conflict SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = 'equal'
                  WHERE resolved_at IS NULL AND id IN (${equal.map(() => '?').join(',')})`, ...equal).catch(() => undefined);
  }
  return open;
}

export interface WaitingRow { tbl: string; remoteId: number; column: string | null; peer: string | null; at: string; tries: number }

/**
 * Rows this device is holding because the row they point at has not arrived yet. Not questions: nothing to answer, and they
 * apply by themselves once the row they need is here. The card shows how many are waiting so a transfer that is incomplete
 * is never invisible.
 */
export async function openWaiting(db: ADb, limit = 100): Promise<WaitingRow[]> {
  return (await db.all<WaitingRow>(
    'SELECT tbl, remote_id AS remoteId, column_name AS column, peer, at, tries FROM sync_waiting WHERE closed_at IS NULL ORDER BY id DESC LIMIT ?', limit));
}

/**
 * Rows that have not landed yet: the ones whose parent has not arrived, plus any an older build parked in
 * sync_deferred behind an owner question (money used to wait there, invisibly, which is what this count now shows).
 */
export const waitingCount = async (db: ADb): Promise<number> =>
  (await db.get<{ n: number }>(
    'SELECT (SELECT COUNT(*) FROM sync_waiting WHERE closed_at IS NULL) + (SELECT COUNT(*) FROM sync_deferred) AS n'))?.n ?? 0;

export const openConflictCount = async (db: ADb): Promise<number> =>
  (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL'))?.n ?? 0;

/**
 * L12, the rule, stated once: a question is NEVER dropped — every one that is filed can be answered. The LIST shows the newest
 * hundred, and the count the card already reads tells it how many more there are, so nothing is hidden. That is why the cap is
 * on reading, not on filing: dropping a question at the door would be the one thing worse than a long list.
 */
export const CONFLICT_PAGE = 100;

/**
 * His answer for one row.
 *   'local'  keep this device's version; the row is marked as agreed so it stops coming back
 *   'remote' take the other device's version (its ids are already translated); same marking afterwards
 *   'dropped' the row cannot be applied at all (a missing parent): just close the question
 * Never touches any other row, and never guesses.
 */
export async function resolveConflict(db: ADb, id: number, choice: 'local' | 'remote' | 'dropped'): Promise<{ resolved: true; tbl: string; localId: number }> {
  const c = await db.get<{ tbl: string; remote_id: number; local_id: number; local_row: string | null; remote_row: string; resolved_at: string | null; reason: string; peer: string | null }>(
    'SELECT tbl, remote_id, local_id, local_row, remote_row, resolved_at, reason, peer FROM sync_conflict WHERE id = ?', id);
  if (!c) throw new Error('CONFLICT_NOT_FOUND');
  if (c.resolved_at) throw new Error('ALREADY_RESOLVED');
  // A row the database refused: «جرّبه تاني» applies it now, «سيبه» closes it without pretending it landed. It is never
  // silently dropped on the way in, and it is never lost either: the values are still here.
  if (c.reason === 'rejected') {
    if (choice === 'remote') {
      const out = await applyRejectedRow(db, id);
      if (!out.applied) throw new Error(out.detail ?? 'REJECTED_AGAIN');
      return { resolved: true, tbl: c.tbl, localId: out.localId };
    }
    await db.run("UPDATE sync_conflict SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = ? WHERE id = ?", choice, id);
    return { resolved: true, tbl: c.tbl, localId: c.local_id };
  }
  const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;

  // A delivery is never undone, and it is never a silent disagreement either. His answer is refused here, where he can be
  // told plainly, instead of being published and failing on the other device's next exchange.
  const here = c.local_row ? (JSON.parse(c.local_row) as Row) : null;
  const there = JSON.parse(c.remote_row) as Row;
  if (here?.delivered_at && choice !== 'dropped' && (there.delivered_at === null || there.delivered_at === undefined || there.status !== 'delivered')) {
    throw new Error('DELIVERY_STANDS');
  }
  if (choice === 'local' && there.delivered_at && !here?.delivered_at) {
    throw new Error('DELIVERED_ELSEWHERE');
  }
  if (choice === 'remote' && c.local_row) {
    const remote = JSON.parse(c.remote_row) as Row;
    // the storage number stays this device's: the other device's value is UNIQUE over there, not here. Its DISPLAY code
    // travels in code_prefix + code_number, so taking its version still shows its sticker number.
    // A DERIVED column is computed, not an opinion: quantity and paid_amount are written by this device's own triggers
    // from the movements it holds, so taking the other version must never stamp its computed figure over ours. That is
    // how two devices end up disagreeing about what he owes a supplier.
    const computed = new Set<string>(DERIVED[c.tbl as MergeTable] ?? []);
    const keys = Object.keys(remote).filter((k) => k !== 'id' && !LOCAL_ONLY.has(k) && !computed.has(k));
    await db.run(`UPDATE ${quote(c.tbl)} SET ${keys.map((k) => `${quote(k)} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => remote[k] as never), c.local_id);
  }
  // the answer must travel: the row is marked as settled and touched, so it is published once and the other device takes
  // this value instead of putting its own back.
  const rejected = choice === 'local' ? snapshotOf(JSON.parse(c.remote_row) as Row) : null;
  await db.run('INSERT INTO sync_agreed (tbl, local_id, rejected) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\'), rejected = excluded.rejected', c.tbl, c.local_id, rejected);
  await db.run(`UPDATE ${quote(c.tbl)} SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`, c.local_id).catch(() => undefined);
  // The answer has to reach the other device as a VALUE it can act on, not as an empty change. The base it publishes
  // is the losing side's value for each column he decided, so the peer reads it as the ordinary sequential change it
  // is: where it still holds the winner nothing is written and its question closes, where it holds the loser the
  // winner is applied and its question closes. (The old code wrote the ANSWERED row into sync_row first, so the
  // publisher computed "no fields changed" and sent a document that named nothing: the peer's copy of the question
  // could never close, and every payment of that row stayed parked behind it for ever.)
  if (c.local_row && (choice === 'local' || choice === 'remote')) {
    const lost = (column: string): unknown => (choice === 'remote' ? here?.[column] : there[column]);
    const disputed = differingFields(here, there, c.tbl).map((f) => f.column)
      .filter((k) => k !== 'id' && /^[a-z_]+$/.test(k));
    const stored = await db.get<{ snapshot: string }>('SELECT snapshot FROM sync_row WHERE tbl = ? AND local_id = ?', c.tbl, c.local_id);
    const agreedBase: Record<string, unknown> = stored ? agreedValues(stored.snapshot) : {};
    for (const column of disputed) agreedBase[column] = lost(column) ?? null;
    agreedBase.id = c.local_id;
    if (Object.keys(agreedBase).length > 1) {
      await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')',
        c.tbl, c.local_id, snapshotOf(agreedBase, c.tbl));
    }
  }
  // The answer must travel even when it does not change the value: the other device asked the same question about the
  // same row, and only a change from here can close it there. One journal row, carried by the exchange that was due.
  if (c.local_id > 0) await db.run("INSERT INTO change_log (tbl, row_id, op, actor) VALUES (?, ?, 'update', 'answer')", c.tbl, c.local_id);
  await db.run('UPDATE sync_conflict SET resolved_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\'), resolution = ? WHERE id = ?', choice, id);
  // the money that was waiting on this row goes in now that it has settled
  if (c.local_id > 0) await drainDeferred(db, c.tbl, c.local_id);
  return { resolved: true, tbl: c.tbl, localId: c.local_id };
}

/**
 * Apply a row the database refused, exactly as it arrived. Used when he answers «جرّبه تاني», and automatically on the next
 * exchange: the usual cause is an order of arrival (a sale before the purchase it draws on), which fixes itself.
 * If the database refuses it again, the sentence is refreshed and the row stays open — never a silent drop.
 */
export async function applyRejectedRow(db: ADb, id: number): Promise<{ applied: boolean; localId: number; detail?: string }> {
  const c = await db.get<{ tbl: string; remote_id: number; remote_row: string; peer: string | null; resolved_at: string | null }>(
    'SELECT tbl, remote_id, remote_row, peer, resolved_at FROM sync_conflict WHERE id = ?', id);
  if (!c) throw new Error('CONFLICT_NOT_FOUND');
  const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;
  const row = JSON.parse(c.remote_row) as Row;
  const uid = typeof row.__uid === 'string' && row.__uid ? row.__uid : null;
  delete row.__uid;
  delete row.__agreed;
  const keys = Object.keys(row).filter((k) => k !== 'id');
  // The identity of a row re-applied from a refusal must be DERIVED, never invented: a retry that mints a fresh uid
  // publishes the same movement under a second identity, and the other device books it twice (the 5,533 double). The
  // change's own identity — table, its remote row id, the device it came from — is stable across every retry.
  const instance = await ensureInstance(db).catch(() => '');
  const derivedUid = uid ?? `r-${sha256Hex(`${instance}:${c.tbl}:${c.remote_id}:${c.peer ?? ''}`).slice(0, 32)}`;
  const known = await db.get<{ local_id: number }>('SELECT local_id FROM sync_uid WHERE tbl = ? AND uid = ?', c.tbl, derivedUid);
  if (known) {
    // It already landed: answering again settles the question and must never write the row a second time.
    await db.run("UPDATE sync_conflict SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = 'remote' WHERE id = ?", id);
    return { applied: true, localId: known.local_id };
  }
  try {
    // A row re-applied from a refusal is still a row that came from the other device: it must not enter this device's
    // journal, or it goes straight back up as if he had typed it.
    const info = await withBalanceGuardsLifted(db, () => withJournalPaused(db, async () => db.run(`INSERT INTO ${quote(c.tbl)} (${keys.map(quote).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
      ...keys.map((k) => row[k] as never))));
    const localId = Number(info.lastId);
    await db.run('INSERT OR IGNORE INTO id_map (tbl, remote_id, local_id) VALUES (?, ?, ?)', c.tbl, c.remote_id, localId);
    await db.run('INSERT INTO sync_uid (tbl, local_id, uid) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET uid = excluded.uid',
      c.tbl, localId, derivedUid);
    const stored = await db.get<Row>(`SELECT * FROM ${quote(c.tbl)} WHERE id = ?`, localId);
    await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')',
      c.tbl, localId, snapshotOf(stored ?? row));
    await db.run("UPDATE sync_conflict SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = 'remote' WHERE id = ?", id);
    if (c.peer) await db.run("UPDATE sync_remote SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE device = ?", c.peer).catch(() => undefined);
    return { applied: true, localId };
  } catch (e) {
    // Same rule as the bundle: a statement here is one row, so anything that is not the connection itself is about this
    // row. It used to rethrow, and because the retry runs after EVERY listener tick, one row the database would not take
    // stopped the listener over and over («المستمع واقف: خطأ داخلي في قاعدة البيانات») while the rest still applied.
    if (isConnectionFailure(e)) throw e;
    const message = e instanceof Error ? e.message : String(e);
    const detail = rejectionDetail({ tbl: c.tbl, peer: c.peer, row, message });
    await db.run("UPDATE sync_conflict SET detail = ?, at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", detail, id)
      .catch(() => undefined);
    return { applied: false, localId: 0, detail };
  }
}

/**
 * Try the refused rows again — on every exchange, before anything else is asked of him. A row that arrived before the row
 * it depends on (a sale before its purchase) lands by itself once that row is here, and closes without a question.
 */
export async function retryRejected(db: ADb, peer?: string | null, limit = 20): Promise<{ applied: number; still: number }> {
  const rows = peer
    ? await db.all<{ id: number }>("SELECT id FROM sync_conflict WHERE resolved_at IS NULL AND reason = 'rejected' AND peer = ? ORDER BY id LIMIT ?", peer, limit)
    : await db.all<{ id: number }>("SELECT id FROM sync_conflict WHERE resolved_at IS NULL AND reason = 'rejected' ORDER BY id LIMIT ?", limit);
  let applied = 0;
  for (const r of rows) {
    try {
      const out = await applyRejectedRow(db, r.id);
      if (out.applied) applied++;
    } catch (e) {
      // one unfixable row must not stop the others from being retried, and must never reach the listener's catch-all
      if (isConnectionFailure(e)) throw e;
    }
  }
  return { applied, still: rows.length - applied };
}

export interface OpenReport { id: number; tbl: string; remoteId: number; peer: string | null; detail: string; at: string }

/**
 * A stock movement is never a line he can act on: while it is parked the retry owns it, and once it lands there is nothing
 * left to say. So every read of this list drops any stock line whose movement is parked or already applied — no flag, no
 * once-only cleanup, and no seen_at condition that a line written before the fix could miss. This is what kept a movement
 * on his screen through two builds: the cleanup deleted unread rows, while this reader never filtered at all.
 */
export async function pruneStockReports(db: ADb): Promise<number> {
  const r = await db.run(
    `DELETE FROM sync_report
      WHERE tbl = 'stock_movements'
        AND (EXISTS (SELECT 1 FROM sync_waiting w
                      WHERE w.tbl = 'stock_movements' AND w.remote_id = sync_report.remote_id AND w.closed_at IS NULL)
          OR EXISTS (SELECT 1 FROM id_map m
                      WHERE m.tbl = 'stock_movements' AND m.remote_id = sync_report.remote_id))`);
  return r.changes;
}

/** What the exchange returned rather than applied, and that he has not read yet. */
export async function openReports(db: ADb, limit = 50): Promise<OpenReport[]> {
  await pruneStockReports(db).catch(() => 0);
  return await db.all<OpenReport>(
    'SELECT id, tbl, remote_id AS remoteId, peer, detail, at FROM sync_report WHERE seen_at IS NULL ORDER BY id DESC LIMIT ?', limit);
}

export const openReportCount = async (db: ADb): Promise<number> =>
  (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_report WHERE seen_at IS NULL'))?.n ?? 0;

/** He has seen them: the card stops counting them, the lines stay as evidence. */
export async function markReportsSeen(db: ADb): Promise<number> {
  const r = await db.run("UPDATE sync_report SET seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE seen_at IS NULL");
  return r.changes;
}

export interface OpenNotice { id: number; tbl: string; remoteId: number; localId: number | null; at: string }

/** Deletions the other device reported. Shown next to the questions; answering one is his call, never ours. */
export async function openNotices(db: ADb, limit = 100): Promise<OpenNotice[]> {
  const rows = await db.all<OpenNotice>(
    'SELECT id, tbl, remote_id AS remoteId, local_id AS localId, at FROM sync_notice WHERE resolved_at IS NULL ORDER BY id LIMIT ?', limit);
  const out: OpenNotice[] = [];
  for (const n of rows) {
    // A notice only earns a place in front of him when answering it could change something. A row this device never had,
    // a row already deleted here, and a row nothing was done to since the last agreement are all "the computer's version
    // is the row" — closing them silently is what stops him reading «الكومبيوتر شال» about a device he never removed.
    const row = n.localId === null ? null : await db.get<Row>(`SELECT * FROM "${n.tbl.replace(/"/g, '""')}" WHERE id = ?`, n.localId);
    const gone = !row || (row.deleted_at !== null && row.deleted_at !== undefined);
    const snap = row && !gone ? await db.get<{ snapshot: string }>('SELECT snapshot FROM sync_row WHERE tbl = ? AND local_id = ?', n.tbl, n.localId) : null;
    const untouched = !snap || snap.snapshot === snapshotOf(row as Row);
    if (gone || untouched) {
      await db.run("UPDATE sync_notice SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = 'kept' WHERE id = ? AND resolved_at IS NULL", n.id);
      continue;
    }
    out.push(n);
  }
  return out;
}

export const openNoticeCount = async (db: ADb): Promise<number> =>
  (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_notice WHERE resolved_at IS NULL'))?.n ?? 0;

/**
 * His answer for a reported deletion.
 *   'deleted-here'  delete the row on this device too, as an ordinary local change (journaled, so both sides agree)
 *   'kept'          keep it; the notice closes and the row is untouched
 */
export async function resolveNotice(db: ADb, id: number, choice: 'deleted-here' | 'kept'): Promise<{ resolved: true; tbl: string; localId: number | null }> {
  const n = await db.get<{ tbl: string; local_id: number | null; resolved_at: string | null }>(
    'SELECT tbl, local_id, resolved_at FROM sync_notice WHERE id = ?', id);
  if (!n) throw new Error('NOTICE_NOT_FOUND');
  if (n.resolved_at) throw new Error('ALREADY_RESOLVED');
  const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;
  if (choice === 'deleted-here' && n.local_id !== null) {
    await db.run(`UPDATE ${quote(n.tbl)} SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND deleted_at IS NULL`, n.local_id);
  }
  await db.run("UPDATE sync_notice SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = ? WHERE id = ?", choice, id);
  return { resolved: true, tbl: n.tbl, localId: n.local_id };
}

/**
 * The compensating entry: when the two devices recorded genuinely different money for the same repair, the merge keeps
 * both (they are real events) and the owner posts one adjustment row to bring the ledger to what he knows is right.
 * This is an ordinary local change: it IS journaled, so the other device learns about it on the next sync.
 */
export async function postCompensation(db: ADb, a: { repairId: number; book: 'capital' | 'profit'; amount: number; note: string }): Promise<{ id: number }> {
  if (!Number.isInteger(a.amount) || a.amount === 0) throw new Error('BAD_AMOUNT');
  const table = a.book === 'capital' ? 'capital_transactions' : 'profit_transactions';
  const info = await db.run(
    `INSERT INTO ${table} (amount, kind, note, ref_type, ref_id) VALUES (?, 'adjustment', ?, 'repair', ?)`,
    a.amount, a.note.trim() || null, a.repairId);
  return { id: Number(info.lastId) };
}

/** What this device currently holds for a repair in one book: the sum of its entries, which is what he is correcting. */
export async function repairLedgerTotal(db: ADb, a: { repairId: number; book: 'capital' | 'profit' }): Promise<number> {
  const table = a.book === 'capital' ? 'capital_transactions' : 'profit_transactions';
  const row = await db.get<{ n: number | null }>(`SELECT SUM(amount) AS n FROM ${table} WHERE ref_type = 'repair' AND ref_id = ?`, a.repairId);
  return row?.n ?? 0;
}

/** Two payments that might be the same one: both times, so he can tell. Nothing has been changed. */
export interface SuspectPayment {
  id: number; tbl: string; amount: number; aAt: string; bAt: string; localId: number; otherId: number; at: string;
}

export interface DroppedPayment {
  id: number; tbl: string; remoteId: number; localId: number; at: string;
  /** the payment it was folded onto and the copy that was not counted */
  row: Row; kept: Row | null;
}

/** Payments the exchange recognised as one and did not count twice: shown to him, never thrown away. */
export async function openDropped(db: ADb, limit = 100): Promise<DroppedPayment[]> {
  const rows = await db.all<{ id: number; tbl: string; remote_id: number; local_id: number; at: string; row: string }>(
    'SELECT id, tbl, remote_id, local_id, at, row FROM sync_dropped WHERE restored_id IS NULL ORDER BY id LIMIT ?', limit);
  const out: DroppedPayment[] = [];
  for (const r of rows) {
    const kept = await db.get<Row>(`SELECT * FROM "${r.tbl}" WHERE id = ?`, r.local_id);
    out.push({ id: r.id, tbl: r.tbl, remoteId: r.remote_id, localId: r.local_id, at: r.at, row: JSON.parse(r.row) as Row, kept: kept ?? null });
  }
  return out;
}

export const droppedCount = async (db: ADb): Promise<number> =>
  ((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_dropped WHERE restored_id IS NULL'))?.n ?? 0);

/**
 * «دي كانت دفعة تانية»: the dropped copy is recorded again as its own payment, through the same path a payment he types
 * takes (so the ledger and the journal follow it to the other device), and the note closes.
 */
export async function restoreDropped(
  db: ADb, id: number,
  createPayment: (a: { tbl: string; repairId: number; supplierId: number | null; amount: number; note: string | null }) => Promise<number | null>,
): Promise<{ createdId: number }> {
  const d = await db.get<{ tbl: string; row: string; restored_id: number | null }>(
    'SELECT tbl, row, restored_id FROM sync_dropped WHERE id = ?', id);
  if (!d) throw new Error('DROPPED_NOT_FOUND');
  if (d.restored_id) throw new Error('ALREADY_RESTORED');
  const row = JSON.parse(d.row) as Row;
  const created = await createPayment({
    tbl: d.tbl,
    repairId: Number(row.repair_id ?? 0),
    supplierId: row.supplier_id === undefined || row.supplier_id === null ? null : Number(row.supplier_id),
    amount: Number(row.amount ?? 0),
    note: typeof row.note === 'string' ? row.note : null,
  });
  if (!created) throw new Error('PAYMENT_NOT_RECORDED');
  await db.run("UPDATE sync_dropped SET restored_id = ?, restored_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", created, id);
  return { createdId: created };
}

export async function openSuspects(db: ADb, limit = 100): Promise<SuspectPayment[]> {
  const rows = await db.all<{ id: number; tbl: string; amount: number; a_at: string; b_at: string; local_id: number; other_id: number; at: string }>(
    'SELECT id, tbl, amount, a_at, b_at, local_id, other_id, at FROM sync_suspect WHERE dismissed_at IS NULL ORDER BY id LIMIT ?', limit);
  return rows.map((r) => ({ id: r.id, tbl: r.tbl, amount: r.amount, aAt: r.a_at, bAt: r.b_at, localId: r.local_id, otherId: r.other_id, at: r.at }));
}

export const suspectCount = async (db: ADb): Promise<number> =>
  ((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_suspect WHERE dismissed_at IS NULL'))?.n ?? 0);

/** «دي دفعتين»: the note closes and NOTHING else happens — no payment is touched, no total moves. */
export async function dismissSuspect(db: ADb, id: number): Promise<{ dismissed: true }> {
  const r = await db.run("UPDATE sync_suspect SET dismissed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND dismissed_at IS NULL", id);
  if (!r.changes) throw new Error('SUSPECT_NOT_FOUND');
  return { dismissed: true };
}
