import { AppError } from '../../core/errors';
import type { TransactionManager } from '../../core/database/transaction';
import type { Piastres } from '../../core/utils/money';
import type { FundSource } from '../../../../shared/types/treasury';
import type { ItemKind } from '../../../../shared/types/enums';
import type { TreasuryService } from '../treasury/treasury.service';
import type { CategoryRepository, DeviceModelRepository, ItemRepository, StockMovementRepository } from './inventory.repository';
import type {
  CashPurchaseInput, Category, CreateItemInput, DeviceModel, Item, ItemListParams, ItemSearchParams, ItemSearchResult,
  StockAlert, StockMovement, StockStats, ToolListParams, ToolRow, ToolStats, UpdateItemInput,
} from './types';
import { cairoMonthRange } from '../treasury/monthRange';

/** Item fields as the API receives them: compatible models arrive as NAMES (created on the fly), not ids. */
export type ItemApiInput = Omit<CreateItemInput, 'compatibleModelIds'> & { compatibleModels?: string[]; openingQuantity?: number };
export type ItemApiPatch = Omit<UpdateItemInput, 'compatibleModelIds'> & { compatibleModels?: string[] };

const NOT_FOUND = () => new AppError('NOT_FOUND', 'الصنف غير موجود', 404);

export class InventoryService {
  constructor(
    private readonly items: ItemRepository,
    private readonly stock: StockMovementRepository,
    private readonly categories: CategoryRepository,
    private readonly tx: TransactionManager,
    private readonly treasury: Pick<TreasuryService, 'postStockPurchase' | 'ensureDrawerCovers'>,
    private readonly models: DeviceModelRepository,
  ) {}

  // ---- used by the part picker (GET /inventory/items/search, /categories) -------------------------
  search(p: ItemSearchParams): ItemSearchResult[] { return this.items.search(p); }
  listCategories(): Category[] { return this.categories.listActive(); }

  // ---- items ---------------------------------------------------------------------------------------
  list(p: ItemListParams): { rows: Item[]; total: number } { return this.items.list(p); }

  getItem(id: number): Item {
    const it = this.items.getById(id);
    if (!it) throw NOT_FOUND();
    return it;
  }

  create(input: ItemApiInput): Item {
    const id = this.tx.run(() => {
      this.assertCategory(input.categoryId);
      this.assertCodeFree(input.internalCode);
      const { compatibleModels, openingQuantity, ...rest } = input;
      const itemId = this.items.create({ ...rest, compatibleModelIds: this.models.resolveMany(compatibleModels ?? []) });
      if (openingQuantity && openingQuantity > 0) {
        this.stock.append({ itemId, changeQty: openingQuantity, reason: 'opening_balance', priceAtTime: input.purchasePrice, refType: null, refId: null, note: null });
      }
      return itemId;
    });
    return this.getItem(id);
  }

  update(id: number, patch: ItemApiPatch): Item {
    this.tx.run(() => {
      if (!this.items.getById(id, false)) throw NOT_FOUND();
      if (patch.categoryId !== undefined) this.assertCategory(patch.categoryId);
      if (patch.internalCode) this.assertCodeFree(patch.internalCode, id);
      const { compatibleModels, ...rest } = patch;
      this.items.update(id, { ...rest, ...(compatibleModels ? { compatibleModelIds: this.models.resolveMany(compatibleModels) } : {}) });
    });
    return this.getItem(id);
  }

  remove(id: number): void {
    this.tx.run(() => {
      if (!this.items.softDelete(id)) throw NOT_FOUND();
    });
  }

  /**
   * Stocktaking: the user types the REAL quantity; the service books the difference as an 'adjustment' movement.
   * The row also carries what he counted and what the book said when he counted it (migration 044): a count is an absolute
   * quantity and it only means anything against that book, so the other device can tell whether it still holds.
   */
  adjust(id: number, a: { newQuantity: number; note?: string | null }): Item {
    this.tx.run(() => {
      const it = this.items.getById(id, false);
      if (!it) throw NOT_FOUND();
      const diff = a.newQuantity - it.quantity;
      if (diff === 0) throw new AppError('VALIDATION_ERROR', 'الكمية الجديدة مساوية للكمية الحالية', 422);
      this.stock.append({ itemId: id, changeQty: diff, reason: 'adjustment', priceAtTime: it.purchasePrice, refType: null, refId: null, note: a.note ?? null, countedQty: a.newQuantity, bookQty: it.quantity });
    });
    return this.getItem(id);
  }

  /** Rule 2a: stock bought straight from capital (no supplier). One transaction: stock movement + capital row. */
  purchaseFromCapital(id: number, a: { quantity: number; unitCost: Piastres; updatePurchasePrice: boolean; note?: string | null; fundFrom?: FundSource }): Item {
    this.tx.run(() => {
      if (!this.items.getById(id, false)) throw NOT_FOUND();
      const movementId = this.stock.append({
        itemId: id, changeQty: a.quantity, reason: 'purchase_receipt', priceAtTime: a.unitCost, refType: null, refId: null, note: a.note ?? null,
      });
      const total = a.quantity * a.unitCost;
      if (total > 0) {
        this.treasury.ensureDrawerCovers(total, a.fundFrom, 'شراء مخزون');
        this.treasury.postStockPurchase({ stockMovementId: movementId, amount: total, note: a.note ?? null });
      }
      if (a.updatePurchasePrice) this.items.update(id, { purchasePrice: a.unitCost });
    });
    return this.getItem(id);
  }

  movements(id: number, page: number, pageSize: number): { rows: StockMovement[]; total: number } {
    if (!this.items.getById(id, false)) throw NOT_FOUND();
    return { rows: this.stock.listByItem(id, pageSize, (page - 1) * pageSize), total: this.stock.countByItem(id) };
  }

  stats(): StockStats { return this.items.getStockStats(); }

  // ---- «الأدوات» section (tools + consumables: they live beside the stock, never inside it) ----------
  tools(p: ToolListParams): { rows: ToolRow[]; total: number } { return this.items.toolsList(p); }
  toolsStats(now: Date = new Date()): ToolStats { return this.items.toolsStats(cairoMonthRange(now).from); }
  toolsValue(): number { return this.items.toolsValue(); }
  /** The category a tool/consumable lands in when the caller does not name one. */
  toolsCategoryId(): number | null { return this.items.toolsCategoryId(); }
  /** The existing item with this name and kind, if the shop already has one (re-buying must not open a second row). */
  findByNameAndKind(name: string, kind: ItemKind): { id: number; purchasePrice: number } | undefined {
    return this.items.findByNameAndKind(name, kind);
  }

  /**
   * A tool or consumable bought from OUTSIDE the suppliers (سوق، محل تاني) and paid out of the drawer: one transaction creates the
   * item, receives its quantity and takes the money out of the drawer (refused if the drawer does not cover it, unless a fund source
   * is given — the same rule as any other stock purchase).
   */
  cashPurchase(a: CashPurchaseInput): Item {
    const id = this.tx.run(() => {
      if (a.kind === 'part') throw new AppError('VALIDATION_ERROR', 'الشراء النقدي هنا للأدوات والمستلزمات فقط', 422);
      // The same name and kind is the same tool: the quantity goes onto that row instead of opening a second one.
      const existing = this.items.findByNameAndKind(a.name, a.kind);
      const categoryId = existing ? null : (a.categoryId ?? this.items.toolsCategoryId());
      if (!existing && !categoryId) throw new AppError('VALIDATION_ERROR', 'لا يوجد تصنيف متاح للأدوات', 422);
      const itemId = existing ? existing.id : this.items.create({
        name: a.name, categoryId: categoryId as number, kind: a.kind, purchasePrice: a.unitCost, sellPrice: 0, minQuantity: a.minQuantity ?? 1,
        condition: 'new', notes: a.boughtFrom ? `اشتريت من: ${a.boughtFrom}` : null, compatibleModelIds: [],
      });
      // the price follows the latest purchase, so the row shows what he actually pays now
      if (existing && existing.purchasePrice !== a.unitCost) this.items.update(itemId, { purchasePrice: a.unitCost });
      const movementId = this.stock.append({
        itemId, changeQty: a.quantity, reason: 'purchase_receipt', priceAtTime: a.unitCost, refType: null, refId: null,
        note: a.note ?? (a.boughtFrom ? `شراء من ${a.boughtFrom}` : null), ...(a.purchasedAt ? { createdAt: a.purchasedAt } : {}),
      });
      const total = a.quantity * a.unitCost;
      if (total > 0) {
        this.treasury.ensureDrawerCovers(total, a.fundFrom, 'شراء أدوات');
        this.treasury.postStockPurchase({ stockMovementId: movementId, amount: total, note: a.boughtFrom ? `شراء ${a.name} من ${a.boughtFrom}` : `شراء ${a.name}` });
      }
      return itemId;
    });
    return this.getItem(id);
  }
  alerts(): StockAlert[] { return this.items.getStockAlerts(); }
  brands(): string[] { return this.items.distinctBrands(); }
  suggestModels(q: string, limit: number): DeviceModel[] { return this.models.suggest(q, limit); }

  // ---- categories ----------------------------------------------------------------------------------
  createCategory(name: string, isScreen: boolean): Category {
    return this.tx.run(() => {
      if (this.categories.existsByName(name)) throw new AppError('CONFLICT', 'يوجد تصنيف بهذا الاسم', 409);
      return this.categories.getById(this.categories.create(name, isScreen))!;
    });
  }

  renameCategory(id: number, name: string): Category {
    return this.tx.run(() => {
      if (!this.categories.getById(id)) throw new AppError('NOT_FOUND', 'التصنيف غير موجود', 404);
      if (this.categories.existsByName(name, id)) throw new AppError('CONFLICT', 'يوجد تصنيف بهذا الاسم', 409);
      this.categories.rename(id, name);
      this.items.rebuildAllSearchText();   // the category name is part of every item's search text
      return this.categories.getById(id)!;
    });
  }

  removeCategory(id: number): void {
    this.tx.run(() => {
      const c = this.categories.getById(id);
      if (!c) throw new AppError('NOT_FOUND', 'التصنيف غير موجود', 404);
      if (c.isSystem) throw new AppError('CONFLICT', 'لا يمكن حذف تصنيف أساسي', 409);
      const n = this.categories.countLiveItems(id);
      if (n > 0) throw new AppError('CONFLICT', `لا يمكن حذف تصنيف يحتوي على ${n} صنف`, 409);
      this.categories.deactivate(id);
    });
  }

  // ---- helpers -------------------------------------------------------------------------------------
  private assertCategory(id: number): void {
    const c = this.categories.getById(id);
    if (!c || !c.isActive) throw new AppError('VALIDATION_ERROR', 'التصنيف غير موجود', 422);
  }
  private assertCodeFree(code: string | null | undefined, exceptId?: number): void {
    if (code && this.items.codeTaken(code, exceptId)) throw new AppError('CONFLICT', 'الكود الداخلي مستخدم لصنف آخر', 409);
  }

  // ---- used by the repairs workflow (through DevicesService ports) --------------------------------

  getPartsForRepair(itemIds: number[]): Array<{ id: number; name: string; quantity: number; sellPrice: Piastres; purchasePrice: Piastres; kind: 'part' | 'tool' | 'consumable' }> {
    const out = [];
    for (const id of itemIds) {
      const it = this.items.getById(id, false);            // live items only
      if (it) out.push({ id: it.id, name: it.name, quantity: it.quantity, sellPrice: it.sellPrice, purchasePrice: it.purchasePrice, kind: it.kind });
    }
    return out;
  }

  /** price_at_time on the movement = wholesale cost at that moment (the same snapshot stored on the repair line). */
  consumeForRepair(repairId: number, lines: Array<{ itemId: number; quantity: number; costAtTime: Piastres }>): void {
    for (const l of lines) {
      this.stock.append({ itemId: l.itemId, changeQty: -l.quantity, reason: 'repair_usage', priceAtTime: l.costAtTime, refType: 'repair', refId: repairId, note: null });
    }
  }

  returnFromRepair(repairId: number, lines: Array<{ itemId: number; quantity: number; costAtTime: Piastres }>, note?: string): void {
    for (const l of lines) {
      this.stock.append({ itemId: l.itemId, changeQty: l.quantity, reason: 'repair_return', priceAtTime: l.costAtTime, refType: 'repair', refId: repairId, note: note ?? null });
    }
  }

  /**
   * A return to the supplier takes the quantity back off the shelf (negative movement on the invoice line it came from).
   * The money side is the supplier balance: supplier_returns nets it out (migration 062).
   */
  returnToSupplier(a: { itemId: number; quantity: number; unitCost: Piastres; purchaseId: number; note?: string | null }): number {
    return this.stock.append({
      itemId: a.itemId, changeQty: -a.quantity, reason: 'adjustment', priceAtTime: a.unitCost,
      refType: 'supplier_purchase', refId: a.purchaseId, note: a.note ?? 'مرتجع للمورد',
    });
  }

  /** Undo the stock of a deleted supplier invoice (negative 'adjustment' tied to the purchase). Fails with INSUFFICIENT_STOCK if it was already used. */
  reversePurchase(a: { itemId: number; quantity: number; unitCost: Piastres; purchaseId: number }): number {
    return this.stock.append({
      itemId: a.itemId, changeQty: -a.quantity, reason: 'adjustment', priceAtTime: a.unitCost,
      refType: 'supplier_purchase', refId: a.purchaseId, note: 'إلغاء فاتورة مورد',
    });
  }

  // ---- FROZEN CONTRACT (used by the suppliers section; keep this signature) ----

  /** Stock arriving from a supplier purchase line. Must run inside a transaction. Returns the stock_movement id. */
  receivePurchase(a: { itemId: number; quantity: number; unitCost: Piastres; purchaseId: number; note?: string | null }): number {
    return this.stock.append({
      itemId: a.itemId, changeQty: a.quantity, reason: 'purchase_receipt', priceAtTime: a.unitCost,
      refType: 'supplier_purchase', refId: a.purchaseId, note: a.note ?? null,
    });
  }
}
