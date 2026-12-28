import { BaseRepository, mapRow, mapRows } from '../../core/database/baseRepository';
import { isFailedSql } from '../../core/database/repairSql';
import type { CapitalFacts, CapitalOpeningRow, CapitalOwnerRow, CapitalPriceRow, CapitalRepairRow, CapitalStockAdjustRow, CapitalSupplierRow, DebtorRow, Detail, StockAlertRow, SupplierDebtRow } from '../../../../shared/types/reports';

/** READ-ONLY queries for the dashboard and the reports (SELECT only; reports may join across modules, nothing here writes). */
export class ReportRepository extends BaseRepository {
  /** Status counts of the repairs RECEIVED in [from, to) (a device stays in the month it came in, whatever its status is now). No range = all of them. */
  repairCounts(from?: string, to?: string): { inRepair: number; ready: number; delivered: number; failed: number } {
    // «delivered» = handed back repaired; «failed» = handed back unrepaired (تعذّر الإصلاح). Each device is in exactly one of the three.
    const r = this.stmt(`SELECT COALESCE(SUM(r.status='in_repair'),0) AS in_repair, COALESCE(SUM(r.status='ready'),0) AS ready,
                                COALESCE(SUM(r.status='delivered' AND ${isFailedSql('r')} = 0),0) AS delivered,
                                COALESCE(SUM(r.status='delivered' AND ${isFailedSql('r')} = 1),0) AS failed
                         FROM repairs r WHERE r.deleted_at IS NULL AND (? IS NULL OR r.received_at >= ?) AND (? IS NULL OR r.received_at < ?)`).get(from ?? null, from ?? null, to ?? null, to ?? null) as { in_repair: number; ready: number; delivered: number; failed: number };
    return { inRepair: r.in_repair, ready: r.ready, delivered: r.delivered, failed: r.failed };
  }
  outstandingRepairs(from?: string, to?: string): number {
    return (this.stmt(`SELECT COALESCE(SUM(MAX(f.remaining,0)),0) AS n FROM v_repair_financials f JOIN repairs r ON r.id = f.repair_id
                       WHERE f.deleted_at IS NULL AND (? IS NULL OR r.received_at >= ?) AND (? IS NULL OR r.received_at < ?)`).get(from ?? null, from ?? null, to ?? null, to ?? null) as { n: number }).n;
  }
  receivedBetween(from: string, to: string): number {
    return (this.stmt('SELECT COUNT(*) AS n FROM repairs WHERE deleted_at IS NULL AND received_at >= ? AND received_at < ?').get(from, to) as { n: number }).n;
  }
  deliveredBetween(from: string, to: string): number {
    return (this.stmt('SELECT COUNT(*) AS n FROM repairs WHERE deleted_at IS NULL AND delivered_at >= ? AND delivered_at < ?').get(from, to) as { n: number }).n;
  }
  collectedBetween(from: string, to: string): number {
    return (this.stmt(`SELECT COALESCE(SUM(p.amount),0) AS n FROM repair_payments p JOIN repairs r ON r.id = p.repair_id
                       WHERE p.deleted_at IS NULL AND r.deleted_at IS NULL AND p.paid_at >= ? AND p.paid_at < ?`).get(from, to) as { n: number }).n;
  }
  /** Sales / parts cost / operation profit of the repairs RECEIVED in the range. */
  repairTotals(from: string, to: string): { sales: number; partsCost: number; operationProfit: number } {
    const r = this.stmt(`SELECT COALESCE(SUM(f.total),0) AS sales, COALESCE(SUM(f.parts_cost),0) AS parts_cost, COALESCE(SUM(f.operation_profit),0) AS profit
                         FROM v_repair_financials f JOIN repairs r ON r.id = f.repair_id
                         WHERE r.deleted_at IS NULL AND r.received_at >= ? AND r.received_at < ?`).get(from, to) as { sales: number; parts_cost: number; profit: number };
    return { sales: r.sales, partsCost: r.parts_cost, operationProfit: r.profit };
  }
  receivedTimes(from: string, to: string): string[] {
    return (this.stmt('SELECT received_at AS t FROM repairs WHERE deleted_at IS NULL AND received_at >= ? AND received_at < ?').all(from, to) as Array<{ t: string }>).map((r) => r.t);
  }
  paymentRows(from: string, to: string): Array<{ at: string; amount: number }> {
    return this.stmt(`SELECT p.paid_at AS at, p.amount FROM repair_payments p JOIN repairs r ON r.id = p.repair_id
                      WHERE p.deleted_at IS NULL AND r.deleted_at IS NULL AND p.paid_at >= ? AND p.paid_at < ?`).all(from, to) as Array<{ at: string; amount: number }>;
  }
  /** Profit coming from repairs (collections + their corrections/reversals) as dated rows. */
  repairProfitRows(from: string, to: string): Array<{ at: string; amount: number }> {
    return this.stmt(`SELECT created_at AS at, amount FROM profit_transactions
                      WHERE kind IN ('repair_collection','repair_adjustment','repair_reversal') AND created_at >= ? AND created_at < ?`).all(from, to) as Array<{ at: string; amount: number }>;
  }
  topItems(from: string, to: string, limit: number): Array<{ itemId: number; name: string; brand: string | null; quantity: number; revenue: number; profit: number }> {
    return mapRows(this.stmt(`
      SELECT ri.item_id, MAX(ri.item_name) AS name, MAX(it.brand) AS brand, SUM(ri.quantity) AS quantity,
             SUM(ri.quantity * ri.price_at_time) AS revenue, SUM(ri.quantity * (ri.price_at_time - ri.cost_at_time)) AS profit
      FROM repair_items ri JOIN repairs r ON r.id = ri.repair_id LEFT JOIN items it ON it.id = ri.item_id
      WHERE r.deleted_at IS NULL AND r.received_at >= ? AND r.received_at < ?
      GROUP BY ri.item_id ORDER BY quantity DESC, revenue DESC LIMIT ?`).all(from, to, limit));
  }
  recentRepairs(limit: number, from?: string, to?: string) {
    return mapRows<{ id: number; deviceCode: string; customerName: string | null; deviceModel: string | null; deviceType: string; status: 'in_repair' | 'ready' | 'delivered'; isFailed: boolean; total: number; remaining: number; receivedAt: string }>(this.stmt(`
      SELECT r.id, r.device_code, c.name AS customer_name, r.device_model, r.device_type, r.status, r.total, f.remaining, r.received_at, ${isFailedSql('r')} AS is_failed
      FROM repairs r JOIN v_repair_financials f ON f.repair_id = r.id LEFT JOIN customers c ON c.id = r.customer_id
      WHERE r.deleted_at IS NULL AND (? IS NULL OR r.received_at >= ?) AND (? IS NULL OR r.received_at < ?)
      ORDER BY r.received_at DESC, r.id DESC LIMIT ?`).all(from ?? null, from ?? null, to ?? null, to ?? null, limit), ['isFailed']);
  }
  debtors(limit: number, from?: string, to?: string): DebtorRow[] {
    // payments summed once per repair (plain GROUP BY) instead of v_repair_financials' correlated subqueries: ~4x faster at 20k repairs
    return mapRows<DebtorRow>(this.stmt(`
      WITH pay AS (SELECT repair_id, SUM(amount) AS paid FROM repair_payments WHERE deleted_at IS NULL GROUP BY repair_id)
      SELECT r.customer_id, c.name, SUM(MAX(r.total - COALESCE(p.paid, 0), 0)) AS outstanding, COUNT(*) AS repairs_count
      FROM repairs r JOIN customers c ON c.id = r.customer_id LEFT JOIN pay p ON p.repair_id = r.id
      WHERE r.deleted_at IS NULL AND (? IS NULL OR r.received_at >= ?) AND (? IS NULL OR r.received_at < ?)
      GROUP BY r.customer_id HAVING outstanding > 0 ORDER BY outstanding DESC LIMIT ?`).all(from ?? null, from ?? null, to ?? null, to ?? null, limit));
  }
  supplierDebts(limit: number): SupplierDebtRow[] {
    return mapRows<SupplierDebtRow>(this.stmt(`
      SELECT s.id AS supplier_id, s.name, b.outstanding FROM suppliers s JOIN v_supplier_balances b ON b.supplier_id = s.id
      WHERE s.deleted_at IS NULL AND b.outstanding > 0 ORDER BY b.outstanding DESC LIMIT ?`).all(limit));
  }
  suppliersOwed(): { outstanding: number; owingCount: number } {
    const r = this.stmt(`SELECT COALESCE(SUM(b.outstanding),0) AS outstanding, COALESCE(SUM(b.outstanding > 0),0) AS owing_count
                         FROM suppliers s JOIN v_supplier_balances b ON b.supplier_id = s.id WHERE s.deleted_at IS NULL`).get() as { outstanding: number; owing_count: number };
    return { outstanding: r.outstanding, owingCount: r.owing_count };
  }
  stockStats(): { distinctItems: number; totalPieces: number; inventoryValue: number; outOfStock: number; lowStock: number } {
    return mapRow(this.stmt(`
      SELECT COUNT(*) AS distinct_items, COALESCE(SUM(quantity),0) AS total_pieces, COALESCE(SUM(quantity * purchase_price),0) AS inventory_value,
             COALESCE(SUM(quantity = 0),0) AS out_of_stock, COALESCE(SUM(quantity > 0 AND quantity <= min_quantity),0) AS low_stock
      FROM items WHERE deleted_at IS NULL AND kind = 'part'`).get());
  }
  stockAlerts(limit: number): StockAlertRow[] {
    return mapRows<StockAlertRow>(this.stmt(`
      SELECT v.item_id, v.name, i.brand, v.quantity, v.min_quantity, v.stock_status FROM v_item_stock_status v JOIN items i ON i.id = v.item_id
      WHERE v.stock_status IN ('out','low') AND i.kind = 'part'
      ORDER BY (v.stock_status = 'out') DESC, v.quantity ASC, v.name LIMIT ?`).all(limit));
  }
  lastBackupAt(): string | null {
    return (this.stmt(`SELECT value FROM settings WHERE key = 'last_backup_at'`).get() as { value: string } | undefined)?.value ?? null;
  }
  /** All-time recorded operations that explain the gap between the owner's capital and what the shop holds, operation by operation (see CapitalFacts). */
  capitalFacts(rowLimit = 60): CapitalFacts {
    const take = <T>(all: T[], value: (r: T) => number): Detail<T> => ({ total: all.reduce((n, r) => n + value(r), 0), rows: all.slice(0, rowLimit), more: Math.max(0, all.length - rowLimit) });
    type R = Record<string, any>;
    const all = (sql: string): R[] => this.stmt(sql).all() as R[];

    const owner = take(all(`SELECT id, kind, amount, note, created_at FROM capital_transactions WHERE kind IN ('deposit','withdraw','profit_transfer','adjustment') ORDER BY created_at DESC, id DESC`)
      .map((r): CapitalOwnerRow => ({ id: r.id, kind: r.kind, amount: r.amount, note: r.note ?? null, createdAt: r.created_at })), (r) => r.amount);

    const opening = take(all(`SELECT i.id AS item_id, i.name, SUM(m.change_qty) AS qty, SUM(m.change_qty * COALESCE(m.price_at_time,0)) AS value
                              FROM stock_movements m JOIN items i ON i.id = m.item_id WHERE m.reason = 'opening_balance' AND i.deleted_at IS NULL AND i.kind = 'part'
                              GROUP BY i.id HAVING value <> 0 ORDER BY ABS(value) DESC`)
      .map((r): CapitalOpeningRow => ({ itemId: r.item_id, itemName: r.name, quantity: r.qty, value: r.value })), (r) => r.value);

    const supplier = take(all(`SELECT p.id, p.supplier_id, s.name AS supplier_name, p.item_name, p.quantity, p.total_cost, p.paid_amount, p.purchased_at
                               FROM supplier_purchases p JOIN suppliers s ON s.id = p.supplier_id
                               WHERE p.deleted_at IS NULL AND s.deleted_at IS NULL AND p.total_cost > p.paid_amount ORDER BY (p.total_cost - p.paid_amount) DESC, p.purchased_at`)
      .map((r): CapitalSupplierRow => ({ purchaseId: r.id, supplierId: r.supplier_id, supplierName: r.supplier_name, itemName: r.item_name, quantity: r.quantity, total: r.total_cost, paid: r.paid_amount, remaining: r.total_cost - r.paid_amount, purchasedAt: r.purchased_at })), (r) => r.remaining);

    const customers = take(all(`
      WITH used AS (SELECT m.ref_id AS rid, -SUM(m.change_qty * COALESCE(m.price_at_time,0)) AS v FROM stock_movements m JOIN items i ON i.id = m.item_id
                    WHERE m.ref_type = 'repair' AND m.reason IN ('repair_usage','repair_return') AND i.deleted_at IS NULL GROUP BY m.ref_id),
           coll AS (SELECT ref_id AS rid, SUM(amount) AS v FROM capital_transactions WHERE ref_type = 'repair' GROUP BY ref_id)
      SELECT r.id, r.device_code, r.device_model, r.device_type, c.name AS customer_name, r.status, r.is_quick, r.deleted_at, r.received_at,
             COALESCE(used.v,0) AS used, COALESCE(coll.v,0) AS collected, f.remaining
      FROM repairs r JOIN v_repair_financials f ON f.repair_id = r.id LEFT JOIN customers c ON c.id = r.customer_id
      LEFT JOIN used ON used.rid = r.id LEFT JOIN coll ON coll.rid = r.id
      WHERE COALESCE(coll.v,0) <> COALESCE(used.v,0) ORDER BY ABS(COALESCE(coll.v,0) - COALESCE(used.v,0)) DESC, r.id DESC`)
      .map((r): CapitalRepairRow => ({ repairId: r.id, deviceCode: r.device_code, deviceModel: r.device_model ?? null, deviceType: r.device_type, customerName: r.customer_name ?? null, status: r.status,
        isQuick: r.is_quick === 1, deleted: r.deleted_at !== null, partsUsed: r.used, collected: r.collected, net: r.collected - r.used, remaining: r.remaining, receivedAt: r.received_at })), (r) => r.net);

    const stockAdjust = take(all(`SELECT m.id, m.item_id, i.name, m.change_qty, m.change_qty * COALESCE(m.price_at_time,0) AS value, m.note, m.created_at
                                  FROM stock_movements m JOIN items i ON i.id = m.item_id WHERE m.reason = 'adjustment' AND i.deleted_at IS NULL AND m.change_qty * COALESCE(m.price_at_time,0) <> 0
                                  ORDER BY m.created_at DESC, m.id DESC`)
      .map((r): CapitalStockAdjustRow => ({ movementId: r.id, itemId: r.item_id, itemName: r.name, quantity: r.change_qty, value: r.value, note: r.note ?? null, createdAt: r.created_at })), (r) => r.value);

    const priceChange = take(all(`SELECT i.id, i.name, i.quantity, i.quantity * i.purchase_price - COALESCE((SELECT SUM(m.change_qty * COALESCE(m.price_at_time,0)) FROM stock_movements m WHERE m.item_id = i.id),0) AS diff
                                  FROM items i WHERE i.deleted_at IS NULL AND i.kind = 'part' AND diff <> 0 ORDER BY ABS(diff) DESC`)
      .map((r): CapitalPriceRow => ({ itemId: r.id, itemName: r.name, quantity: r.quantity, value: r.diff })), (r) => r.value);

    return {
      drawer: this.balance('capital_transactions'), stock: this.stockStats().inventoryValue, tools: this.toolsValue(),
      owner, opening, supplier: { ...supplier, total: this.suppliersOwed().outstanding }, customers, stockAdjust, priceChange,
    };
  }
  /** What the tools and consumables on the shelf are worth at cost (kept out of the stock value on purpose). */
  toolsValue(): number {
    return (this.stmt(`SELECT COALESCE(SUM(quantity * purchase_price),0) AS n FROM items
                       WHERE deleted_at IS NULL AND kind IN ('tool','consumable')`).get() as { n: number }).n;
  }
  balance(table: 'capital_transactions' | 'profit_transactions'): number {
    return (this.stmt(`SELECT COALESCE(SUM(amount),0) AS n FROM ${table}`).get() as { n: number }).n;
  }
  sumKind(table: 'capital_transactions' | 'profit_transactions', kinds: string[], from: string, to: string): number {
    const marks = kinds.map(() => '?').join(',');
    return (this.stmt(`SELECT COALESCE(SUM(amount),0) AS n FROM ${table} WHERE kind IN (${marks}) AND created_at >= ? AND created_at < ?`).get(...kinds, from, to) as { n: number }).n;
  }

  // ---- forecast inputs (read-only) ----
  firstReceivedAt(): string | null {
    return (this.stmt('SELECT MIN(received_at) AS t FROM repairs WHERE deleted_at IS NULL').get() as { t: string | null }).t;
  }
  deliveredTimes(from: string, to: string): string[] {
    return (this.stmt('SELECT delivered_at AS t FROM repairs WHERE deleted_at IS NULL AND delivered_at >= ? AND delivered_at < ?').all(from, to) as Array<{ t: string }>).map((r) => r.t);
  }
  /** Invoice and parts cost of every device received in the range (one row each, dated by its received_at). */
  salesRows(from: string, to: string): Array<{ at: string; total: number; partsCost: number }> {
    return this.stmt(`SELECT r.received_at AS at, f.total AS total, f.parts_cost AS partsCost FROM v_repair_financials f JOIN repairs r ON r.id = f.repair_id
                      WHERE r.deleted_at IS NULL AND r.received_at >= ? AND r.received_at < ?`).all(from, to) as Array<{ at: string; total: number; partsCost: number }>;
  }
  /** Devices waiting for the customer, and since when the oldest has been ready (its last move to «جاهز», else its receipt). */
  readyDevices(): { count: number; oldestSince: string | null } {
    const r = this.stmt(`SELECT COUNT(*) AS n, MIN(since) AS oldest FROM (
                           SELECT COALESCE((SELECT MAX(h.changed_at) FROM repair_status_history h WHERE h.repair_id = r.id AND h.to_status = 'ready'), r.received_at) AS since
                           FROM repairs r WHERE r.status = 'ready' AND r.deleted_at IS NULL)`).get() as { n: number; oldest: string | null };
    return { count: r.n, oldestSince: r.oldest };
  }
  /** Parts used in repairs received in the range whose stock is now at or under its minimum, most used first. */
  soldShortItems(from: string, to: string, limit: number): string[] {
    return (this.stmt(`SELECT MAX(it.name) AS name FROM repair_items ri JOIN repairs r ON r.id = ri.repair_id JOIN items it ON it.id = ri.item_id
                       WHERE r.deleted_at IS NULL AND it.deleted_at IS NULL AND r.received_at >= ? AND r.received_at < ? AND it.quantity <= it.min_quantity
                       GROUP BY ri.item_id ORDER BY SUM(ri.quantity) DESC LIMIT ?`).all(from, to, limit) as Array<{ name: string }>).map((r) => r.name);
  }
}
