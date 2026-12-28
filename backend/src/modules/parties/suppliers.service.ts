import { AppError } from '../../core/errors';
import type { Db } from '../../core/database/connection';
import type { TransactionManager } from '../../core/database/transaction';
import { nowIso } from '../../core/utils/dates';
import type { InventoryService } from '../inventory/inventory.service';
import type { FundSource } from '../../../../shared/types/treasury';
import type { TreasuryService } from '../treasury/treasury.service';
import { SupplierPaymentRepository, SupplierPurchaseRepository, SupplierRepository, SupplierReturnRepository } from './parties.repository';
import type { PartyInput, Supplier, SupplierBalance, SupplierPayment, SupplierPurchase, SupplierReturn, SupplierWithBalance } from './types';
import type { SupplierReturnReason } from '../../../../shared/types/enums';

export interface SupplierServiceDeps { db: Db; tx: TransactionManager; inventory: InventoryService; treasury: TreasuryService }

export interface SupplierStatement { supplier: SupplierWithBalance; purchases: SupplierPurchase[]; payments: SupplierPayment[]; returns: SupplierReturn[] }
export interface PurchaseInput {
  itemId?: number | null; itemName?: string; quantity: number; unitCost: number; paidNow: number; purchasedAt?: string; note?: string | null; fundFrom?: FundSource;
}
export interface InvoiceLineInput {
  itemId?: number | null; itemName?: string; quantity: number; unitCost: number;
  /** What the line is, when it creates a NEW item (an existing item keeps its own kind). */
  kind?: 'part' | 'tool' | 'consumable';
  newItem?: { name: string; categoryId?: number; brand?: string | null; sellPrice: number; minQuantity?: number; kind?: 'part' | 'tool' | 'consumable' };
}
export interface InvoiceInput { lines: InvoiceLineInput[]; paidNow: number; purchasedAt?: string; note?: string | null; fundFrom?: FundSource }
export interface PaymentResult { payment: SupplierPayment; allocations: Array<{ purchaseId: number; itemName: string; amount: number }>; outstanding: number }

const egp = (piastres: number): string => (piastres / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
const NOT_FOUND = () => new AppError('NOT_FOUND', 'المورد غير موجود', 404);

/** Suppliers, their invoices (one row = one invoice line) and payments. Every write is ONE transaction (rules 2b and 3). */
export class SupplierService {
  private readonly suppliers: SupplierRepository;
  private readonly purchases: SupplierPurchaseRepository;
  private readonly payments: SupplierPaymentRepository;
  private readonly returns: SupplierReturnRepository;

  constructor(protected readonly deps: SupplierServiceDeps) {
    this.suppliers = new SupplierRepository(deps.db);
    this.purchases = new SupplierPurchaseRepository(deps.db);
    this.payments = new SupplierPaymentRepository(deps.db);
    this.returns = new SupplierReturnRepository(deps.db);
  }

  // ---- suppliers --------------------------------------------------------------------------------------
  list(q: string, owingOnly: boolean): SupplierWithBalance[] { return this.suppliers.listWithBalances(q, owingOnly); }
  summary() { return this.suppliers.memo('suppliers.summary', () => this.suppliers.summary()); }
  totalOutstanding(): number { return this.suppliers.getTotalOutstanding(); }

  get(id: number): SupplierWithBalance {
    const s = this.suppliers.getWithBalance(id);
    if (!s) throw NOT_FOUND();
    return s;
  }

  create(input: PartyInput): SupplierWithBalance {
    const id = this.deps.tx.run(() => this.suppliers.create(input));
    return this.get(id);
  }

  update(id: number, patch: Partial<PartyInput>): SupplierWithBalance {
    this.deps.tx.run(() => {
      if (!this.suppliers.getById(id)) throw NOT_FOUND();
      this.suppliers.update(id, patch);
    });
    return this.get(id);
  }

  remove(id: number): void {
    this.deps.tx.run(() => {
      if (!this.suppliers.getById(id)) throw NOT_FOUND();
      this.suppliers.assertDeletable(id);
      this.suppliers.softDelete(id);
    });
  }

  statement(id: number): SupplierStatement {
    return { supplier: this.get(id), purchases: this.purchases.listBySupplier(id), payments: this.payments.listBySupplier(id), returns: this.returns.listBySupplier(id) };
  }

  /**
   * A return to the supplier, made from the invoice LINE it came from (never from the supplier row): only what that line still holds
   * can go back (bought − already returned), the quantity leaves the shelf, and the line's value comes off this supplier's balance.
   * A cash purchase from outside has no invoice line, so it has no return.
   */
  addReturn(supplierId: number, a: { purchaseId: number; quantity: number; reason?: SupplierReturnReason; returnedAt?: string; note?: string | null }): { returned: SupplierReturn; outstanding: number } {
    return this.deps.tx.run(() => {
      if (!this.suppliers.getById(supplierId)) throw NOT_FOUND();
      const p = this.purchases.getById(a.purchaseId);
      if (!p || p.supplierId !== supplierId) throw new AppError('NOT_FOUND', 'الفاتورة غير موجودة عند هذا المورد', 404);
      if (a.quantity > p.returnableQty) {
        throw new AppError('CONFLICT', p.returnableQty === 0
          ? 'الكمية اللي على السطر ده رجعت خلاص للمورد'
          : `الكمية المتاحة للمرتجع من السطر ده ${p.returnableQty} فقط`, 409, { returnableQty: p.returnableQty });
      }
      const id = this.returns.create({
        supplierId, purchaseId: p.id, itemId: p.itemId, itemName: p.itemName, quantity: a.quantity, unitCost: p.unitCost,
        reason: a.reason ?? 'defective', ...(a.returnedAt ? { returnedAt: a.returnedAt } : {}), note: a.note ?? null,
      });
      if (p.itemId != null) {
        this.deps.inventory.returnToSupplier({ itemId: p.itemId, quantity: a.quantity, unitCost: p.unitCost, purchaseId: p.id, note: `مرتجع للمورد: ${p.itemName}` });
      }
      return { returned: this.returns.getById(id)!, outstanding: this.suppliers.getBalance(supplierId).outstanding };
    });
  }

  /** Every return this supplier received (newest first). */
  listReturns(supplierId: number): SupplierReturn[] {
    if (!this.suppliers.getById(supplierId)) throw NOT_FOUND();
    return this.returns.listBySupplier(supplierId);
  }

  // ---- invoices (rule 2b) -------------------------------------------------------------------------------
  /**
   * One supplier invoice = one or more lines; each line is a row in supplier_purchases booked for its FULL value (a debt).
   * A line can be an existing inventory item, a NEW item (created in the inventory here, with zero stock, then it receives
   * the quantity), or — legacy — a free-text name that never touches the inventory.
   * If `paidNow` > 0 it is paid at once: ONE payment, spread over the lines in order, and the money leaves capital.
   * Everything is one transaction: any failing line leaves nothing behind.
   */
  addInvoice(supplierId: number, input: InvoiceInput): { purchases: SupplierPurchase[]; payment: SupplierPayment | null } {
    return this.deps.tx.run(() => {
      if (!this.suppliers.getById(supplierId)) throw NOT_FOUND();
      const total = input.lines.reduce((sum, l) => sum + l.quantity * l.unitCost, 0);
      if (input.paidNow > total) throw new AppError('OVERPAYMENT', `المدفوع (${egp(input.paidNow)}) أكبر من قيمة الفاتورة (${egp(total)})`, 422);

      const created = new Map<string, number>();                       // the same new item typed on two lines is created once
      const rows: Array<{ id: number; total: number; itemName: string }> = [];
      for (const line of input.lines) {
        let itemId = line.itemId ?? null;
        let itemName = line.itemName?.trim() ?? '';
        if (line.newItem) {
          const kind = line.newItem.kind ?? line.kind ?? 'part';
          const categoryId = line.newItem.categoryId ?? (kind === 'part' ? null : this.deps.inventory.toolsCategoryId());
          if (categoryId === null) throw new AppError('VALIDATION_ERROR', 'التصنيف مطلوب', 422);
          const key = `${categoryId}|${line.newItem.name.trim().toLowerCase()}`;
          itemId = created.get(key) ?? this.deps.inventory.findByNameAndKind(line.newItem.name, kind)?.id ?? null;
          if (itemId === null) {
            itemId = this.deps.inventory.create({
              name: line.newItem.name, categoryId, brand: line.newItem.brand ?? null,
              kind,
              purchasePrice: line.unitCost, sellPrice: line.newItem.sellPrice, minQuantity: line.newItem.minQuantity ?? 1, condition: 'new',
            } as Parameters<InventoryService['create']>[0]).id;
            created.set(key, itemId);
          }
        }
        if (itemId !== null) itemName = this.deps.inventory.getItem(itemId).name;       // 404 if the item doesn't exist
        if (!itemName) throw new AppError('VALIDATION_ERROR', 'اسم الصنف مطلوب', 422);

        const purchaseId = this.purchases.create({
          supplierId, itemId, itemName, quantity: line.quantity, unitCost: line.unitCost,
          ...(input.purchasedAt ? { purchasedAt: input.purchasedAt } : {}), note: input.note ?? null,
        });
        if (itemId !== null) this.deps.inventory.receivePurchase({ itemId, quantity: line.quantity, unitCost: line.unitCost, purchaseId, note: input.note ?? null });
        rows.push({ id: purchaseId, total: line.quantity * line.unitCost, itemName });
      }

      let payment: SupplierPayment | null = null;
      if (input.paidNow > 0) {
        const paymentId = this.payments.create(supplierId, input.paidNow, input.note ?? null, input.purchasedAt ?? nowIso());
        let left = input.paidNow;
        for (const r of rows) {
          const take = Math.min(left, r.total);
          if (take > 0) { this.payments.allocate(paymentId, r.id, take); left -= take; }
          if (left === 0) break;
        }
        this.deps.treasury.ensureDrawerCovers(input.paidNow, input.fundFrom, 'دفعة فاتورة مورد');
        this.deps.treasury.postSupplierPayment({ paymentId, amount: input.paidNow, note: rows.length === 1 ? `دفعة فاتورة: ${rows[0]!.itemName}` : `دفعة فاتورة (${rows.length} أصناف)` });
        payment = this.payments.listBySupplier(supplierId).find((p) => p.id === paymentId) ?? null;
      }
      return { purchases: rows.map((r) => this.purchases.getById(r.id)!), payment };
    });
  }

  /** Single-line invoice (kept for the older endpoint). */
  addPurchase(supplierId: number, input: PurchaseInput): { purchase: SupplierPurchase; payment: SupplierPayment | null } {
    const r = this.addInvoice(supplierId, {
      lines: [{ ...(input.itemId != null ? { itemId: input.itemId } : {}), ...(input.itemName ? { itemName: input.itemName } : {}), quantity: input.quantity, unitCost: input.unitCost }],
      paidNow: input.paidNow, ...(input.purchasedAt ? { purchasedAt: input.purchasedAt } : {}), note: input.note ?? null,
      ...(input.fundFrom ? { fundFrom: input.fundFrom } : {}),
    });
    return { purchase: r.purchases[0]!, payment: r.payment };
  }

  /**
   * Cancelling a line NEVER removes it: the row stays in the statement marked «ملغي» with its name, quantity, value and
   * date, the stock it brought in goes back out, and the supplier's balance drops by its value. The owner's rule after a
   * line he cancelled could not be identified again: «انا عايزك تمنع الحذف نهائي اصلا دي كارثه بالنسبه ليا».
   *
   * Refused while money was paid against it (that money already left the drawer and is allocated to this line) and while
   * a return is booked against it (part of the quantity is already back at the supplier, so taking the whole line out of
   * stock would take back stock that is not there). The item itself is never touched by any of this.
   */
  cancelPurchase(supplierId: number, purchaseId: number): void {
    this.deps.tx.run(() => {
      const p = this.purchases.getById(purchaseId);
      if (!p || p.supplierId !== supplierId) throw new AppError('NOT_FOUND', 'الفاتورة غير موجودة', 404);
      if (p.paidAmount > 0) throw new AppError('CONFLICT', 'لا يمكن إلغاء سطر سُدِّد منه مبلغ', 409);
      if (this.returns.countByPurchase(purchaseId) > 0) throw new AppError('CONFLICT', 'لا يمكن إلغاء سطر رجع منه للمورد', 409);
      if (!this.purchases.softDelete(purchaseId)) throw new AppError('CONFLICT', 'تعذّر إلغاء السطر', 409);
      if (p.itemId != null) this.deps.inventory.reversePurchase({ itemId: p.itemId, quantity: p.quantity, unitCost: p.unitCost, purchaseId });
    });
  }

  /** Bring a cancelled line back: the stock it had brought in goes in again, and the balance counts it again. */
  restorePurchase(supplierId: number, purchaseId: number): void {
    this.deps.tx.run(() => {
      const p = this.purchases.getByIdIncludingCancelled(purchaseId);
      if (!p || p.supplierId !== supplierId) throw new AppError('NOT_FOUND', 'السطر غير موجود', 404);
      if (!p.cancelledAt) throw new AppError('CONFLICT', 'السطر مش ملغي أصلاً', 409);
      if (p.itemId != null && !this.deps.inventory.getItem(p.itemId)) {
        throw new AppError('CONFLICT', 'الصنف اللي كان على السطر ده اتحذف من المخزن. رجّعه الأول وبعدين رجّع السطر.', 409);
      }
      if (!this.purchases.restore(purchaseId)) throw new AppError('CONFLICT', 'تعذّر إرجاع السطر', 409);
      if (p.itemId != null) {
        this.deps.inventory.receivePurchase({ itemId: p.itemId, quantity: p.quantity, unitCost: p.unitCost, purchaseId, note: 'إرجاع سطر ملغي' });
      }
    });
  }

  // ---- payments (rule 3) --------------------------------------------------------------------------------
  /** One amount spread over the unpaid invoices, OLDEST FIRST; more than the debt is refused. The money leaves capital. */
  pay(supplierId: number, a: { amount: number; note?: string | null; paidAt?: string; fundFrom?: FundSource }): PaymentResult {
    return this.deps.tx.run(() => {
      if (!this.suppliers.getById(supplierId)) throw NOT_FOUND();
      const debt = this.suppliers.getBalance(supplierId).outstanding;
      if (debt === 0) throw new AppError('VALIDATION_ERROR', 'لا توجد مديونية على هذا المورد', 422);
      if (a.amount > debt) throw new AppError('OVERPAYMENT', `المبلغ (${egp(a.amount)}) أكبر من المديونية (${egp(debt)})`, 422);

      const paymentId = this.payments.create(supplierId, a.amount, a.note ?? null, a.paidAt ?? nowIso());
      const allocations: PaymentResult['allocations'] = [];
      let left = a.amount;
      for (const inv of this.purchases.listOpenOldestFirst(supplierId)) {
        if (left === 0) break;
        const take = Math.min(left, inv.remaining);
        this.payments.allocate(paymentId, inv.id, take);
        allocations.push({ purchaseId: inv.id, itemName: inv.itemName, amount: take });
        left -= take;
      }
      this.deps.treasury.ensureDrawerCovers(a.amount, a.fundFrom, 'سداد مورد');
      this.deps.treasury.postSupplierPayment({ paymentId, amount: a.amount, note: a.note ?? 'سداد مورد' });
      const payment = this.payments.listBySupplier(supplierId).find((p) => p.id === paymentId)!;
      return { payment, allocations, outstanding: this.suppliers.getBalance(supplierId).outstanding };
    });
  }
}

export type { Supplier, SupplierBalance };
