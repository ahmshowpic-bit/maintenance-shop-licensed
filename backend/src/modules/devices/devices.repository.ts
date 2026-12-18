import { AppError } from '../../core/errors';
import { BaseRepository, mapRow, mapRows } from '../../core/database/baseRepository';
import type { Db } from '../../core/database/connection';
import type { SequenceRepository } from '../../core/database/coreRepositories';
import { isFailedSql } from '../../core/database/repairSql';
import { nowIso } from '../../core/utils/dates';
import { assertPiastres } from '../../core/utils/money';
import { REPAIR_STATUSES, type RepairStatus } from '../../../../shared/types/enums';
import { LEGACY_PREFIX, type DeviceCodePrefix } from '../../../../shared/deviceCode';
import type {
  CustomerOutstanding, NewRepair, NewRepairItem, RepairAmountsPatch, RepairItem, RepairLedgerTarget,
  RepairListParams, RepairPayment, RepairStats, RepairStatusHistoryRow, RepairWithFinancials,
} from './types';

const FIN_SELECT = `SELECT r.*, f.paid_total, f.remaining, f.parts_cost, f.operation_profit, ${isFailedSql('r')} AS is_failed
                    FROM repairs r JOIN v_repair_financials f ON f.repair_id = r.id`;

const BOOLS = ['isQuick', 'isFailed'] as const;

export class RepairRepository extends BaseRepository {
  constructor(db: Db, private readonly sequences: SequenceRepository, private readonly codePrefix: DeviceCodePrefix = LEGACY_PREFIX) { super(db); }

  private computeTotal(a: RepairAmountsPatch): number {
    assertPiastres(a.partsTotal, 'partsTotal'); assertPiastres(a.laborCost, 'laborCost'); assertPiastres(a.discount, 'discount');
    const total = a.partsTotal + a.laborCost - a.discount;
    if (total < 0 || a.discount < 0) throw new AppError('VALIDATION_ERROR', 'الخصم أكبر من إجمالي الفاتورة', 422);
    return total;
  }

  /**
   * Allocates repair_number + device_code (DV-0001…) from sequences: never reused, even after deletion.
   *
   * The number is this device's own; `code_prefix` records WHICH platform wrote it, so the app shows PC-0025 here and
   * MB-0025 for one made on the phone (the stored device_code keeps its DV- shape: that column's CHECK is part of the
   * shipped schema). Until this was written, every repair made on the PC was stamped as legacy and showed DV- forever,
   * while the phone has been writing MB- all along.
   */
  create(input: NewRepair): { id: number; repairNumber: number; deviceCode: string } {
    this.requireTx('repairs.create');
    const repairNumber = this.sequences.next('repair_number');
    const codeNumber = this.sequences.next('device_code');
    const deviceCode = `DV-${String(codeNumber).padStart(4, '0')}`;
    const codePrefix = this.codePrefix === LEGACY_PREFIX ? null : this.codePrefix;
    const total = this.computeTotal(input);
    const id = Number(this.stmt(`
      INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_type, device_model, problem,
                           parts_total, labor_cost, discount, total, status, received_at, notes, is_quick)
      VALUES (@repairNumber, @deviceCode, @codePrefix, @codeNumber, @customerId, @deviceType, @deviceModel, @problem,
              @partsTotal, @laborCost, @discount, @total, 'in_repair', @receivedAt, @notes, @isQuick)`).run({
      repairNumber, deviceCode, codePrefix, codeNumber, customerId: input.customerId, deviceType: input.deviceType ?? 'موبايل',
      deviceModel: input.deviceModel ?? null, problem: input.problem ?? null, partsTotal: input.partsTotal,
      laborCost: input.laborCost, discount: input.discount, total, receivedAt: input.receivedAt ?? nowIso(), notes: input.notes ?? null, isQuick: input.isQuick ? 1 : 0,
    }).lastInsertRowid);
    return { id, repairNumber, deviceCode };
  }

  updateInfo(id: number, patch: { customerId?: number; deviceType?: string; deviceModel?: string | null; problem?: string | null; notes?: string | null; warrantyDays?: number }): boolean {
    return this.patchRow('repairs', id, patch, {
      customerId: 'customer_id', deviceType: 'device_type', deviceModel: 'device_model', problem: 'problem', notes: 'notes', warrantyDays: 'warranty_days',
    });
  }

  /** «طياري» flag. Cleared when a quick job is converted to a regular repair. */
  setQuick(id: number, isQuick: boolean): boolean {
    this.requireTx('repairs.setQuick');
    return this.stmt('UPDATE repairs SET is_quick = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL').run(isQuick ? 1 : 0, nowIso(), id).changes > 0;
  }

  updateAmounts(id: number, a: RepairAmountsPatch): boolean {
    this.requireTx('repairs.updateAmounts');
    return this.stmt(`UPDATE repairs SET parts_total = ?, labor_cost = ?, discount = ?, total = ?, updated_at = ?
                      WHERE id = ? AND deleted_at IS NULL`).run(a.partsTotal, a.laborCost, a.discount, this.computeTotal(a), nowIso(), id).changes > 0;
  }

  /** Returns null when unchanged. delivered_at is stamped by the DB trigger on the first 'delivered'. */
  changeStatus(id: number, to: RepairStatus): { from: RepairStatus; to: RepairStatus } | null {
    this.requireTx('repairs.changeStatus');
    if (!REPAIR_STATUSES.includes(to)) throw new AppError('VALIDATION_ERROR', 'حالة غير صالحة', 422);
    const cur = this.stmt('SELECT status FROM repairs WHERE id = ? AND deleted_at IS NULL').get(id) as { status: RepairStatus } | undefined;
    if (!cur) throw new AppError('NOT_FOUND', 'عملية الصيانة غير موجودة', 404);
    if (cur.status === to) return null;
    this.stmt('UPDATE repairs SET status = ?, updated_at = ? WHERE id = ?').run(to, nowIso(), id);
    return { from: cur.status, to };
  }

  softDelete(id: number): boolean {
    this.requireTx('repairs.softDelete');
    return this.stmt('UPDATE repairs SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL').run(nowIso(), nowIso(), id).changes > 0;
  }

  getById(id: number): RepairWithFinancials | undefined {
    const r = this.stmt(`${FIN_SELECT} WHERE r.id = ? AND r.deleted_at IS NULL`).get(id);
    return r ? mapRow<RepairWithFinancials>(r, BOOLS) : undefined;
  }
  getByDeviceCode(code: string): RepairWithFinancials | undefined {
    const r = this.stmt(`${FIN_SELECT} WHERE r.device_code = ? AND r.deleted_at IS NULL`).get(code.trim().toUpperCase());
    return r ? mapRow<RepairWithFinancials>(r, BOOLS) : undefined;
  }

  /** True when a repair with this DV code existed but was deleted (so "not found" can say so). */
  isDeletedCode(code: string): boolean {
    return this.stmt(`SELECT 1 AS x FROM repairs WHERE device_code = ? AND deleted_at IS NOT NULL`).get(code.trim().toUpperCase()) !== undefined;
  }

  /**
   * Filters: status, customer, free text (device code / repair number / model / problem / matching customers),
   * owingOnly (remaining > 0) and a received_at range [from, to). The model match ignores spaces/dashes/case
   * ("a12" finds "A 12"). COUNT and rows use the same WHERE (both join v_repair_financials).
   */
  list(p: RepairListParams): { rows: RepairWithFinancials[]; total: number } {
    const q = (p.q ?? '').trim();
    const esc = (v: string): string => v.replace(/[\\%_]/g, (c) => `\\${c}`);
    const where = `r.deleted_at IS NULL
      AND (@status IS NULL OR r.status = @status)
      AND (@customerId IS NULL OR r.customer_id = @customerId)
      AND (@owingOnly = 0 OR f.remaining > 0)
      AND (@quickOnly = 0 OR r.is_quick = 1)
      AND (@from IS NULL OR r.received_at >= @from)
      AND (@to IS NULL OR r.received_at < @to)
      AND (@q = '' OR (@qExactCode IS NOT NULL AND r.device_code = @qExactCode)
           OR r.device_code LIKE '%' || @qLike || '%' ESCAPE '\\'
           OR CAST(r.repair_number AS TEXT) = @q
           OR REPLACE(REPLACE(r.device_model, ' ', ''), '-', '') LIKE '%' || @qCompactLike || '%' ESCAPE '\\'
           OR r.problem LIKE '%' || @qLike || '%' ESCAPE '\\'
           OR r.customer_id IN (SELECT value FROM json_each(@customerIdsJson)))`;
    const named = {
      status: p.status ?? null, customerId: p.customerId ?? null, owingOnly: p.owingOnly ? 1 : 0, quickOnly: p.quickOnly ? 1 : 0,
      from: p.receivedFrom ?? null, to: p.receivedTo ?? null,
      q, qLike: esc(q), qCompactLike: esc(q.replace(/[\s-]+/g, '') || q), customerIdsJson: JSON.stringify(p.customerIds ?? []),
      // «dv25» and «٢٥» mean DV-0025, exactly as /by-code reads them: the list used to match the typed text literally, so a
      // spelling the by-code route accepted found nothing in the search box.
      qExactCode: p.exactCode ?? null,
    };
    const total = (this.stmt(`SELECT COUNT(*) AS n FROM repairs r JOIN v_repair_financials f ON f.repair_id = r.id WHERE ${where}`).get(named) as { n: number }).n;
    // a query that is just a number ("25") puts DV-0025 first, ahead of DV-0125 / DV-0250 which merely contain it
    const rows = this.stmt(`${FIN_SELECT} WHERE ${where}
      ORDER BY (@exactCode IS NOT NULL AND r.device_code = @exactCode) DESC, r.received_at DESC, r.id DESC LIMIT @limit OFFSET @offset`)
      .all({ ...named, exactCode: p.exactCode ?? null, limit: Math.min(p.limit ?? 50, 500), offset: p.offset ?? 0 });
    return { rows: mapRows<RepairWithFinancials>(rows, BOOLS), total };
  }

  /** Rule 1 targets. The service diffs these against treasury sums for ref ('repair', id) and posts the difference. */
  getLedgerTarget(id: number): RepairLedgerTarget | undefined {
    const r = this.stmt(`SELECT repair_id, paid_total, parts_cost, target_capital, target_profit FROM v_repair_financials WHERE repair_id = ?`).get(id);
    return r ? mapRow<RepairLedgerTarget>(r) : undefined;
  }

  // ---- dashboard numbers (devices part) ------------------------------------------------------
  getStats(): RepairStats {
    return mapRow<RepairStats>(this.stmt(`
      SELECT COUNT(*)                          AS repairs_count,
             COALESCE(SUM(total), 0)           AS total_sales,
             COALESCE(SUM(operation_profit),0) AS operations_profit,
             COALESCE(SUM(MAX(remaining, 0)), 0) AS outstanding_total   -- an advance (remaining < 0) never hides what others owe
      FROM v_repair_financials WHERE deleted_at IS NULL`).get());
  }
  countByStatus(): Record<RepairStatus, number> {
    const out: Record<RepairStatus, number> = { in_repair: 0, ready: 0, delivered: 0 };
    for (const r of this.stmt('SELECT status, COUNT(*) AS n FROM repairs WHERE deleted_at IS NULL GROUP BY status').all() as Array<{ status: RepairStatus; n: number }>) out[r.status] = r.n;
    return out;
  }
  /** متبقي عند كل عميل (names are joined by the parties service, not here). */
  outstandingByCustomer(onlyOwing = true): CustomerOutstanding[] {
    return mapRows<CustomerOutstanding>(this.stmt(`
      SELECT customer_id, SUM(MAX(remaining, 0)) AS outstanding, COUNT(*) AS repairs_count
      FROM v_repair_financials WHERE deleted_at IS NULL
      GROUP BY customer_id HAVING (@onlyOwing = 0 OR SUM(MAX(remaining, 0)) > 0) ORDER BY outstanding DESC`).all({ onlyOwing: onlyOwing ? 1 : 0 }));
  }
}

export class RepairItemRepository extends BaseRepository {
  add(i: NewRepairItem): number {
    this.requireTx('repairItems.add');
    assertPiastres(i.priceAtTime, 'priceAtTime'); assertPiastres(i.costAtTime, 'costAtTime');
    return Number(this.stmt(`INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time)
                             VALUES (@repairId, @itemId, @itemName, @quantity, @priceAtTime, @costAtTime)`).run({ ...i }).lastInsertRowid);
  }
  remove(id: number): boolean {
    this.requireTx('repairItems.remove');
    // A tombstone, never a missing row: the other device must be able to tell "he removed this line" from "it never
    // arrived", and an older copy of the line must not put it back.
    return this.stmt('UPDATE repair_items SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL').run(nowIso(), nowIso(), id).changes > 0;
  }
  listByRepair(repairId: number): RepairItem[] {
    return mapRows<RepairItem>(this.stmt(`SELECT ri.*, it.brand AS item_brand FROM repair_items ri LEFT JOIN items it ON it.id = ri.item_id
                                   WHERE ri.repair_id = ? ORDER BY ri.id`).all(repairId));
  }
  sumTotals(repairId: number): { partsTotal: number; partsCost: number } {
    return mapRow(this.stmt(`SELECT COALESCE(SUM(quantity*price_at_time),0) AS parts_total, COALESCE(SUM(quantity*cost_at_time),0) AS parts_cost
                             FROM repair_items WHERE repair_id = ? AND deleted_at IS NULL`).get(repairId));
  }
}


/** Local idempotency for «طياري» submit (migration 054, never synced). */
export class QuickRequestRepository extends BaseRepository {
  findRepairId(requestId: string): number | undefined {
    const r = this.stmt('SELECT repair_id FROM quick_request WHERE request_id = ?').get(requestId) as { repair_id: number } | undefined;
    return r?.repair_id;
  }
  remember(requestId: string, repairId: number): void {
    this.requireTx('quickRequest.remember');
    this.stmt('INSERT INTO quick_request (request_id, repair_id) VALUES (?, ?) ON CONFLICT(request_id) DO NOTHING').run(requestId, repairId);
  }
}

export class RepairPaymentRepository extends BaseRepository {
  add(repairId: number, amount: number, note: string | null = null, paidAt: string = nowIso()): number {
    this.requireTx('repairPayments.add');
    assertPiastres(amount, 'amount');
    return Number(this.stmt('INSERT INTO repair_payments (repair_id, amount, paid_at, note) VALUES (?, ?, ?, ?)').run(repairId, amount, paidAt, note).lastInsertRowid);
  }
  update(id: number, patch: { amount?: number; paidAt?: string; note?: string | null }): boolean {
    this.requireTx('repairPayments.update');
    if (patch.amount !== undefined) assertPiastres(patch.amount, 'amount');
    return this.patchRow('repair_payments', id, patch, { amount: 'amount', paidAt: 'paid_at', note: 'note' });
  }
  softDelete(id: number): boolean {
    this.requireTx('repairPayments.softDelete');
    return this.stmt('UPDATE repair_payments SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL').run(nowIso(), nowIso(), id).changes > 0;
  }
  getById(id: number): RepairPayment | undefined {
    const r = this.stmt('SELECT * FROM repair_payments WHERE id = ? AND deleted_at IS NULL').get(id);
    return r ? mapRow<RepairPayment>(r) : undefined;
  }
  listByRepair(repairId: number): RepairPayment[] {
    return mapRows<RepairPayment>(this.stmt('SELECT * FROM repair_payments WHERE repair_id = ? AND deleted_at IS NULL ORDER BY paid_at, id').all(repairId));
  }
  sumByRepair(repairId: number): number {
    return (this.stmt('SELECT COALESCE(SUM(amount),0) AS n FROM repair_payments WHERE repair_id = ? AND deleted_at IS NULL').get(repairId) as { n: number }).n;
  }
}

export class RepairStatusHistoryRepository extends BaseRepository {
  append(repairId: number, from: RepairStatus | null, to: RepairStatus, note: string | null = null): void {
    this.requireTx('repairStatusHistory.append');
    this.stmt('INSERT INTO repair_status_history (repair_id, from_status, to_status, note) VALUES (?, ?, ?, ?)').run(repairId, from, to, note);
  }
  listByRepair(repairId: number): RepairStatusHistoryRow[] {
    return mapRows<RepairStatusHistoryRow>(this.stmt('SELECT * FROM repair_status_history WHERE repair_id = ? ORDER BY id').all(repairId));
  }
}
