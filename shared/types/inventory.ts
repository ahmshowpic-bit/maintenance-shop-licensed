import type { FundSource } from './treasury';
import type { Piastres } from './common';
import type { ItemCondition, ItemKind, ItemOrigin, StockReason, StockStatus } from './enums';

export interface Category { id: number; name: string; isScreen: boolean; sortOrder: number; isSystem: boolean; isActive: boolean; createdAt: string }

/** One row of GET /inventory/items/search (what the part picker shows). */
export interface ItemSearchResult {
  id: number; name: string; categoryId: number; categoryName: string; brand: string | null; kind: ItemKind;
  internalCode: string | null; quantity: number; minQuantity: number; sellPrice: Piastres; purchasePrice: Piastres;
  screenType: string | null; hasFrame: boolean | null; stockStatus: StockStatus;
  /** names of the device models this part fits */ compatibleModels?: string[];
}
export interface ItemSearchQuery { q?: string; categoryId?: number; inStockOnly?: boolean; limit?: number;
  /** Which kinds the picker may offer: the repairs picker asks for parts + consumables, the stock screens for parts only. */
  kinds?: ItemKind[] }

// ---- full inventory section (list / details / writes) ---------------------------------------------------------

export interface DeviceModel { id: number; name: string; nameNorm: string; brand: string | null; createdAt: string }

export interface InventoryItem {
  id: number; name: string; categoryId: number; categoryName?: string; brand: string | null; kind: ItemKind; internalCode: string | null;
  quantity: number; minQuantity: number; purchasePrice: Piastres; sellPrice: Piastres;
  condition: ItemCondition; origin: ItemOrigin | null; screenType: string | null; hasFrame: boolean | null; notes: string | null;
  usageCount: number; createdAt: string; updatedAt: string; compatibleModels?: DeviceModel[];
}

/** `kind: 'tools'` = tools AND consumables together (the «الأدوات» section); 'part' = المخزون. */
export type ItemKindFilter = ItemKind | 'tools';
export interface ItemListQuery { q?: string; categoryId?: number; status?: StockStatus; kind?: ItemKindFilter; page?: number; pageSize?: number }

/** Body of POST /inventory/items (stock is never sent directly: openingQuantity becomes an 'opening_balance' movement). */
export interface CreateInventoryItem {
  name: string; categoryId: number; brand?: string | null; kind?: ItemKind; internalCode?: string | null; minQuantity?: number;
  purchasePrice: Piastres; sellPrice: Piastres; condition?: ItemCondition; origin?: ItemOrigin | null;
  screenType?: string | null; hasFrame?: boolean | null; notes?: string | null; compatibleModels?: string[]; openingQuantity?: number;
}
export type UpdateInventoryItem = Partial<Omit<CreateInventoryItem, 'openingQuantity'>>;

export interface AdjustStockBody { newQuantity: number; note?: string | null }
export interface PurchaseFromCapitalBody { quantity: number; unitCost: Piastres; updatePurchasePrice: boolean; note?: string | null; fundFrom?: FundSource }

export interface StockMovementRow {
  id: number; itemId: number; changeQty: number; reason: StockReason; priceAtTime: Piastres | null;
  refType: 'repair' | 'supplier_purchase' | 'manual' | null; refId: number | null; note: string | null; createdAt: string;
}
export interface StockStats {
  distinctItems: number; totalPieces: number; inventoryValue: Piastres; outOfStock: number; lowStock: number; screenPieces: number; screenModels: number;
}
export interface StockAlert { itemId: number; name: string; brand?: string | null; quantity: number; minQuantity: number; stockStatus: 'out' | 'low' }

// ---- «الأدوات» section: tools and consumables, with where each one came from --------------------------------

/** One row of the tools list: the item plus the source of its last purchase (supplier invoice or a cash purchase). */
export interface ToolRow {
  id: number; name: string; kind: ItemKind; brand: string | null; categoryId: number; categoryName: string;
  quantity: number; minQuantity: number; purchasePrice: Piastres; updatedAt: string;
  /** 'supplier' = a line on a supplier invoice (supplierName set) · 'cash' = bought from outside, paid from the drawer · null = no purchase yet. */
  lastSource: 'supplier' | 'cash' | null;
  lastSupplierId: number | null; lastSupplierName: string | null; lastPurchaseAt: string | null; lastPurchaseQty: number | null;
}
export interface ToolListQuery { q?: string; type?: 'all' | 'tool' | 'consumable' | 'low'; page?: number; pageSize?: number }
export interface ToolStats {
  toolsCount: number; consumablesCount: number; monthPurchases: Piastres; runningLow: number; /** Of runningLow, how many are at zero (خلص) rather than merely low. */ finished: number; totalPieces: number; totalValue: Piastres;
}
/** Cash purchase from outside the suppliers: creates the item and pays for it out of the drawer in one transaction. */
export interface CashPurchaseBody {
  name: string; kind: ItemKind; categoryId?: number; quantity: number; unitCost: Piastres;
  /** Where it was bought (سوق العصر…). Free text: a cash purchase has no supplier account. */
  boughtFrom?: string | null; purchasedAt?: string; note?: string | null;
  minQuantity?: number; fundFrom?: FundSource;
}
