/**
 * Keeping the queue's history bounded.
 *
 * On the shop's plan storage is 1 GiB for the whole project, shared by every shop, so history he will never read is not free.
 * Everything here only removes what has already served its purpose: journal entries the other device has, questions and
 * notices he answered, reports he has seen, and agreements for rows that no longer exist. Nothing undelivered and nothing
 * open is ever touched.
 */
import type { ADb } from '../database/adb';
import { pruneDelivered } from '../database/changeLog';
import { pruneRecent } from './recent';

export interface PruneCounts {
  journal: number; conflicts: number; notices: number; reports: number; agreed: number; deferred: number; dropped: number; recent: number;
}

export interface PruneOptions {
  /** how long answered questions, seen reports and delivered journal entries are kept as evidence */
  days?: number;
  /** the newest reports are kept even when older than `days` */
  keepReports?: number;
}

export async function pruneQueue(db: ADb, opts: PruneOptions = {}): Promise<PruneCounts> {
  const days = opts.days ?? 30;
  const keepReports = opts.keepReports ?? 200;
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  const journal = await pruneDelivered(db, days);
  const conflicts = (await db.run('DELETE FROM sync_conflict WHERE resolved_at IS NOT NULL AND resolved_at < ?', cutoff)).changes;
  const notices = (await db.run('DELETE FROM sync_notice WHERE resolved_at IS NOT NULL AND resolved_at < ?', cutoff)).changes;
  // reports: seen and old, and never more than the newest `keepReports` even if he never opened them
  // a report he has seen and that is old goes; anything beyond the newest `keepReports` goes too, seen or not
  const reports = (await db.run(`DELETE FROM sync_report
      WHERE (seen_at IS NOT NULL AND seen_at < ?)
         OR (id NOT IN (SELECT id FROM sync_report ORDER BY id DESC LIMIT ${keepReports}) AND at < ?)`, cutoff, cutoff)).changes;
  // an agreement only matters while the row it is about exists
  const agreed = (await db.run(`DELETE FROM sync_agreed WHERE NOT EXISTS (
      SELECT 1 FROM sync_row r WHERE r.tbl = sync_agreed.tbl AND r.local_id = sync_agreed.local_id)
    AND at < ?`, cutoff)).changes;
  const deferred = (await db.run(`DELETE FROM sync_deferred WHERE NOT EXISTS (
      SELECT 1 FROM sync_row r WHERE r.tbl = sync_deferred.parent_tbl AND r.local_id = sync_deferred.parent_local_id)`)).changes;
  const dropped = (await db.run('DELETE FROM sync_dropped WHERE restored_id IS NOT NULL AND at < ?', cutoff)).changes;
  const recent = await pruneRecent(db);
  return { journal, conflicts, notices, reports, agreed, deferred, dropped, recent };
}
