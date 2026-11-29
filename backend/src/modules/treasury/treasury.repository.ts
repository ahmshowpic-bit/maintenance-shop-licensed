import { AppError } from '../../core/errors';
import { BaseRepository, mapRows } from '../../core/database/baseRepository';
import type { Db } from '../../core/database/connection';
import { nowIso } from '../../core/utils/dates';
import { assertPiastres } from '../../core/utils/money';
import type { CapitalKind, ProfitKind } from '../../../../shared/types/enums';
import type { LedgerEntry } from '../../../../shared/types/treasury';
import type {
  CapitalRefType, CapitalTransaction, LedgerListParams, NewLedgerEntry, ProfitRefType, ProfitTransaction,
} from './types';

/** Append-only ledger. There is deliberately no update() or delete(): corrections are new rows. */
abstract class LedgerRepository<K extends string, R extends string> extends BaseRepository {
  protected abstract readonly table: 'capital_transactions' | 'profit_transactions';
  constructor(db: Db) { super(db); }

  append(e: NewLedgerEntry<K, R>): number {
    this.requireTx(`${this.table}.append`);
    assertPiastres(e.amount, 'amount');
    if (e.amount === 0) throw new AppError('VALIDATION_ERROR', 'amount must be non-zero', 422);
    return Number(this.stmt(`INSERT INTO ${this.table} (amount, kind, note, ref_type, ref_id, created_at)
                             VALUES (@amount, @kind, @note, @refType, @refId, @createdAt)`).run({
      amount: e.amount, kind: e.kind, note: e.note ?? null, refType: e.refType ?? null, refId: e.refId ?? null, createdAt: e.createdAt ?? nowIso(),
    }).lastInsertRowid);
  }

  /** The balance IS the sum of the ledger. */
  balance(): number {
    return (this.stmt(`SELECT COALESCE(SUM(amount), 0) AS n FROM ${this.table}`).get() as { n: number }).n;
  }

  /** Net amount already posted for one business object (e.g. everything posted for repair #7). */
  sumByRef(refType: R, refId: number): number {
    return (this.stmt(`SELECT COALESCE(SUM(amount), 0) AS n FROM ${this.table} WHERE ref_type = ? AND ref_id = ?`).get(refType, refId) as { n: number }).n;
  }

  sumByKind(kind: K, from?: string, to?: string): number {
    return (this.stmt(`SELECT COALESCE(SUM(amount),0) AS n FROM ${this.table}
                       WHERE kind = @kind AND (@from IS NULL OR created_at >= @from) AND (@to IS NULL OR created_at < @to)`)
      .get({ kind, from: from ?? null, to: to ?? null }) as { n: number }).n;
  }

  /**
   * One page of the ledger, newest first, with the running balance after each row and a readable label of what it refers to.
   * The running total is computed over the WHOLE ledger and only then filtered, so filters never change the balances shown.
   */
  page(p: LedgerListParams = {}): { rows: Array<LedgerEntry<K>>; total: number } {
    const binds = { kind: p.kind ?? null, from: p.from ?? null, to: p.to ?? null };
    // the running balance is computed over the WHOLE ledger (a window over every row), then filtered; the readable label of what a row refers to
    // is looked up only for the rows of this page (not for every row of the ledger as before)
    const where = `WHERE (@kind IS NULL OR kind = @kind) AND (@from IS NULL OR created_at >= @from) AND (@to IS NULL OR created_at < @to)`;
    // the count needs no running balance and no labels: a plain count over the filtered ledger
    const total = (this.stmt(`SELECT COUNT(*) AS n FROM ${this.table} ${where}`).get(binds) as { n: number }).n;
    const rows = mapRows<LedgerEntry<K>>(this.stmt(`WITH w AS (SELECT t.*, SUM(t.amount) OVER (ORDER BY t.id) AS balance_after FROM ${this.table} t)
      SELECT w.*,
        CASE w.ref_type
          WHEN 'repair' THEN (SELECT r.device_code FROM repairs r WHERE r.id = w.ref_id)
          WHEN 'supplier_payment' THEN (SELECT s.name FROM supplier_payments sp JOIN suppliers s ON s.id = sp.supplier_id WHERE sp.id = w.ref_id)
          WHEN 'stock_movement' THEN (SELECT i.name FROM stock_movements m JOIN items i ON i.id = m.item_id WHERE m.id = w.ref_id)
        END AS ref_label
      FROM w ${where} ORDER BY w.id DESC LIMIT @limit OFFSET @offset`)
      .all({ ...binds, limit: Math.min(p.limit ?? 50, 500), offset: p.offset ?? 0 }));
    return { rows, total };
  }

  list(p: LedgerListParams = {}): Array<NewLedgerEntry<K, R> & { id: number; createdAt: string }> {
    return mapRows(this.stmt(`SELECT * FROM ${this.table}
      WHERE (@kind IS NULL OR kind = @kind) AND (@from IS NULL OR created_at >= @from) AND (@to IS NULL OR created_at < @to)
      ORDER BY id DESC LIMIT @limit OFFSET @offset`).all({
      kind: p.kind ?? null, from: p.from ?? null, to: p.to ?? null, limit: Math.min(p.limit ?? 100, 1000), offset: p.offset ?? 0,
    }));
  }
}

export class CapitalRepository extends LedgerRepository<CapitalKind, CapitalRefType> {
  protected readonly table = 'capital_transactions' as const;
  override list(p?: LedgerListParams): CapitalTransaction[] { return super.list(p) as unknown as CapitalTransaction[]; }
}

export class ProfitRepository extends LedgerRepository<ProfitKind, ProfitRefType> {
  protected readonly table = 'profit_transactions' as const;
  override list(p?: LedgerListParams): ProfitTransaction[] { return super.list(p) as unknown as ProfitTransaction[]; }
}
