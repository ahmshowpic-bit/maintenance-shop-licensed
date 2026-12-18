import { BaseRepository } from '../../core/database/baseRepository';
import { nowIso } from '../../core/utils/dates';

/**
 * The pairs of repairs that are the same repair, entered on both devices (migration 037). Reading them is the sync
 * service's job; this is the part that acts on a pair he answered, so it runs inside the same transaction as the repair
 * it changes.
 */
export interface DuplicateRow { id: number; tbl: string; a_id: number; b_id: number; score: 'exact' | 'close'; decided_at: string | null; decision: 'left' | 'merged' | null }

export class DuplicateRepository extends BaseRepository {
  get(id: number): DuplicateRow | undefined {
    return this.db.prepare('SELECT id, tbl, a_id, b_id, score, decided_at, decision FROM sync_duplicate WHERE id = ?').get(id) as DuplicateRow | undefined;
  }

  openCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM sync_duplicate WHERE decided_at IS NULL').get() as { n: number }).n;
  }

  decide(id: number, decision: 'left' | 'merged'): void {
    this.db.prepare('UPDATE sync_duplicate SET decided_at = ?, decision = ? WHERE id = ? AND decided_at IS NULL').run(nowIso(), decision, id);
  }

  /**
   * The surviving customer takes the phone (and the notes) the other copy's customer has and it does not — the number he
   * typed must not disappear with the duplicate. Returns what was copied, for the report.
   */
  copyMissingContact(toCustomerId: number, fromCustomerId: number): string[] {
    const from = this.db.prepare('SELECT phone, notes FROM customers WHERE id = ?').get(fromCustomerId) as { phone: string | null; notes: string | null } | undefined;
    const to = this.db.prepare('SELECT phone, notes FROM customers WHERE id = ?').get(toCustomerId) as { phone: string | null; notes: string | null } | undefined;
    if (!from || !to) return [];
    const copied: string[] = [];
    for (const column of ['phone', 'notes'] as const) {
      const theirs = (from[column] ?? '').trim();
      const ours = (to[column] ?? '').trim();
      if (theirs && !ours) {
        this.db.prepare(`UPDATE customers SET ${column} = ?, updated_at = ? WHERE id = ?`).run(theirs, nowIso(), toCustomerId);
        copied.push(column);
      }
    }
    return copied;
  }

  /** Parts and payments only the duplicate has: they belong to the repair, so they follow it. */
  moveParts(ids: number[], toRepairId: number): number {
    if (!ids.length) return 0;
    const r = this.db.prepare(`UPDATE repair_items SET repair_id = ? WHERE id IN (${ids.map(() => '?').join(',')})`).run(toRepairId, ...ids);
    return r.changes;
  }

  movePayments(ids: number[], toRepairId: number): number {
    if (!ids.length) return 0;
    const r = this.db.prepare(`UPDATE repair_payments SET repair_id = ? WHERE id IN (${ids.map(() => '?').join(',')})`).run(toRepairId, ...ids);
    return r.changes;
  }

  /**
   * Status history is append-only (LEDGER_IMMUTABLE triggers): its rows can never be re-pointed at the survivor.
   * The entries only the duplicate has are appended to the survivor as new rows, keeping their original time and
   * note; the duplicate's own rows stay untouched on the tombstoned copy, so no history is edited or erased.
   */
  copyHistory(ids: number[], toRepairId: number): number {
    if (!ids.length) return 0;
    const r = this.db.prepare(
      `INSERT INTO repair_status_history (repair_id, from_status, to_status, note, changed_at)
       SELECT ?, from_status, to_status, note, changed_at FROM repair_status_history WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY id`)
      .run(toRepairId, ...ids);
    return r.changes;
  }
}
