/**
 * The two sides of the pull, wired: answer what the peer asked for, and apply what the peer answered.
 *
 * The pass could always re-send its own rows; it could only COUNT the rows the peer held and it lacked. A row that
 * existed only on the peer therefore stayed missing for ever — a repair_items row waiting for a repair the phone has
 * never had, with every queue empty and the figures apart. repairTransfer.ts carries the request and its rules; this
 * module is what actually reads a request, answers it, and applies the answer.
 *
 * Two properties matter more than the transfer itself:
 *  - The answer is applied through applyMergeBundle, the same merge the bootstrap uses. So revision ordering, "never
 *    overwrite a row changed locally since", and reference translation are the rules already proven there, not new ones.
 *  - Applying the same answer twice leaves the same state. The merge is idempotent by uid; the answer is deleted only
 *    after a successful apply, so an interrupted pass simply applies it again.
 */
import type { ADb } from '../database/adb';
import { txFor } from '../database/adb';
import { MERGE_ORDER, type MergeTable } from './canonical';
import { applyMergeBundle, type Row } from './merge';
import { sha256Hex } from './sha256';
import {
  buildAnswer, parseAnswer, parseInbox, peerOf, repairAnswersPath, repairInboxPath, type RepairTable,
} from './repairTransfer';

export type Role = 'pc' | 'android';

/**
 * This device's own rows for the requested uids, in the shape the merge applies: the row's columns, its uid, and the
 * author/seq/acceptedAt the merge uses to order it. A uid this device does not hold is simply not in the result — the
 * peer reports it as still missing rather than receiving a row invented to fill the gap.
 */
export async function rowsForAsk(db: ADb, tbl: RepairTable, uids: readonly string[], at: string): Promise<Array<Row & { __tbl: string }>> {
  if (!uids.length) return [];
  const marks = uids.map(() => '?').join(',');
  const rows = await db.all<Record<string, unknown>>(
    `SELECT s.uid AS __uid, r.* FROM sync_uid s JOIN ${tbl} r ON r.id = s.local_id WHERE s.tbl = ? AND s.uid IN (${marks})`,
    tbl, ...uids).catch(() => [] as Array<Record<string, unknown>>);
  return rows.map((r) => ({ ...r, __author: 'peer', __seq: 0, __acceptedAt: at, __tbl: tbl }) as Row & { __tbl: string });
}

/** Answer the peer's inbox: the rows it asked for, capped and digested, written to its answers document. */
export async function answerInbox(
  db: ADb, client: { getDoc(p: string): Promise<{ fields?: Record<string, unknown> } | null>; patchDoc(p: string, f: Record<string, string | number | boolean | null>): Promise<unknown>; deleteDoc(p: string): Promise<unknown> },
  role: Role, at: string,
): Promise<{ answered: number; asks: number }> {
  const doc = await client.getDoc(repairInboxPath(role)).catch(() => null);
  const asks = parseInbox(doc?.fields);
  if (!asks) return { answered: 0, asks: 0 };
  const rows: Array<Record<string, unknown>> = [];
  for (const ask of asks) rows.push(...await rowsForAsk(db, ask.tbl, ask.uids, at));
  if (!rows.length) return { answered: 0, asks: asks.length };
  const answer = buildAnswer(rows, sha256Hex);
  await client.patchDoc(repairAnswersPath(peerOf(role)), {
    rows: JSON.stringify(answer.rows), digest: answer.digest, count: answer.count,
    truncated: answer.truncated, at,
  });
  // Cleared only after the answer is written: a request answered twice is the same answer, a request lost is not.
  await client.deleteDoc(repairInboxPath(role)).catch(() => undefined);
  return { answered: answer.count, asks: asks.length };
}

/**
 * Apply the peer's answer through the merge, one table at a time in merge order so a parent lands before its child, in
 * one transaction so an interrupted apply leaves nothing half-done. Returns what was applied and what did not arrive.
 */
export async function applyAnswer(
  db: ADb, client: { getDoc(p: string): Promise<{ fields?: Record<string, unknown> } | null>; deleteDoc(p: string): Promise<unknown> },
  role: Role, at: string,
): Promise<{ applied: number; tables: string[]; merge: Record<string, unknown> }> {
  const doc = await client.getDoc(repairAnswersPath(role)).catch(() => null);
  const answer = parseAnswer(doc?.fields, sha256Hex);
  if (!answer) return { applied: 0, tables: [], merge: { why: 'no answer' } };
  const byTable = new Map<string, Row[]>();
  for (const raw of answer.rows) {
    const tbl = String((raw as { __tbl?: unknown }).__tbl ?? '');
    if (!(MERGE_ORDER as readonly string[]).includes(tbl)) continue;   // an answer may not name a table the merge does not know
    (byTable.get(tbl) ?? byTable.set(tbl, []).get(tbl)!).push({ ...raw, __author: 'peer', __seq: Number((raw as { __seq?: unknown }).__seq ?? 0), __acceptedAt: at });
  }
  let applied = 0;
  const tables: string[] = [];
  const merge: Record<string, unknown> = {};
  await txFor(db).run(async () => {
    for (const tbl of MERGE_ORDER) {
      const rows = byTable.get(tbl);
      if (!rows?.length) continue;
      const res = await applyMergeBundle(db, { from: 'peer', rows: { [tbl]: rows } as Partial<Record<MergeTable, Row[]>> });
      // The merge's own verdict is kept: a row that did not land must say whether it was inserted, deferred for a
      // missing parent, rejected, or a conflict — otherwise "the pull ran and nothing arrived" is unanswerable.
      merge[tbl] = { inserted: res.inserted[tbl] ?? 0, updated: res.updated[tbl] ?? 0, unchanged: res.unchanged,
        conflicts: res.conflicts.length, deferred: (res.deferred ?? []).length, rejected: (res.rejected ?? []).length, why: (res.rejected ?? []).map((r) => String((r as { why?: unknown }).why ?? '')).slice(0, 3), skipped: (res.skipped ?? []).length };
      applied += rows.length;
      tables.push(tbl);
    }
  });
  await client.deleteDoc(repairAnswersPath(role)).catch(() => undefined);
  return { applied, tables, merge };
}
