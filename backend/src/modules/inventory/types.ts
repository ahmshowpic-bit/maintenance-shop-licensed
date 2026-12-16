import type { ItemCondition, ItemOrigin, StockReason, StockStatus } from '../../../../shared/types/enums';
import type { Piastres } from '../../core/utils/money';

export interface DeviceModel { id: number; name: string; nameNorm: string; brand: string | null; createdAt: string }

export interface Item {
  id: number; name: string; nameNorm: string; categoryId: number; categoryName?: string;
  brand: string | null; internalCode: string | null;
  quantity: number; minQuantity: number; purchasePrice: Piastres; sellPrice: Piastres;
  condition: ItemCondition; origin: ItemOrigin | null;
  screenType: string | null; hasFrame: boolean | null; notes: string | null;
  usageCount: number; createdAt: string; updatedAt: string; deletedAt: string | null;
  compatibleModels?: DeviceModel[];
}

/** Note: no `quantity`. Stock only changes through stock_movements (opening_balance / purchase_receipt / ...). */
export interface CreateItemInput {
  name: string; categoryId: number; brand?: string | null; internalCode?: string | null;
  minQuantity?: number; purchasePrice: Piastres; sellPrice: Piastres;
  condition?: ItemCondition; origin?: ItemOrigin | null;
  screenType?: string | null; hasFrame?: boolean | null; notes?: string | null;
  compatibleModelIds?: number[];
}
export type UpdateItemInput = Partial<CreateItemInput>;

export interface ItemSearchParams { q: string; categoryId?: number; inStockOnly?: boolean; limit?: number }
export type { Category, ItemSearchResult } from '../../../../shared/types/inventory';
export interface ItemListParams { q?: string; categoryId?: number; stockStatus?: StockStatus; limit?: number; offset?: number }

export interface StockMovement {
  id: number; itemId: number; changeQty: number; reason: StockReason; priceAtTime: Piastres | null;
  refType: 'repair' | 'supplier_purchase' | 'manual' | null; refId: number | null; note: string | null; createdAt: string;
}
export type NewStockMovement = Omit<StockMovement, 'id' | 'createdAt'> & {
  createdAt?: string;
  /** a count: what he counted, and what the book said when he counted it (a count is absolute, never a delta) */
  countedQty?: number | null;
  bookQty?: number | null;
};

export interface StockStats {
  distinctItems: number; totalPieces: number; inventoryValue: Piastres;
  outOfStock: number; lowStock: number; screenPieces: number; screenModels: number;
}
export interface StockAlert { itemId: number; name: string; brand?: string | null; quantity: number; minQuantity: number; stockStatus: 'out' | 'low' }
