import type { Piastres } from '../../core/utils/money';
import type { ItemKind, SupplierReturnReason } from '../../../../shared/types/enums';

export interface Party { id: number; name: string; phone: string | null; notes: string | null; createdAt: string; updatedAt: string; deletedAt: string | null }
export type Customer = Party;
export interface CustomerWithStats extends Customer { pinnedAt: string | null; repairsCount: number; totalBilled: Piastres; totalPaid: Piastres; remaining: Piastres }
export type Supplier = Party;
export interface PartyInput { name: string; phone?: string | null; notes?: string | null }

export interface SupplierBalance { supplierId: number; totalPurchases: Piastres; totalPaid: Piastres; outstanding: Piastres }
export interface SupplierWithBalance extends Supplier, Omit<SupplierBalance, 'supplierId'> {}

export interface SupplierPurchase {
  id: number; supplierId: number; itemId: number | null; itemName: string; quantity: number;
  unitCost: Piastres; totalCost: Piastres; paidAmount: Piastres; remaining: Piastres;
  purchasedAt: string; note: string | null; createdAt: string; deletedAt: string | null;
  /** part | tool | consumable, from the inventory row the line was received into (null for a free-text legacy line). */
  kind?: ItemKind | null;
  /** Already sent back to the supplier on this line, and how much can still go back (bought − returned). */
  returnedQty: number; returnableQty: number;
  /** When the line was cancelled. The row is never removed: it stays in the statement marked «ملغي». */
  cancelledAt: string | null;
}

/** A return to the supplier. Always made from the invoice line it came from, so the source is never guessed. */
export interface SupplierReturn {
  id: number; supplierId: number; purchaseId: number; itemId: number | null; itemName: string; quantity: number;
  unitCost: Piastres; totalCost: Piastres; reason: SupplierReturnReason; returnedAt: string; note: string | null; createdAt: string;
}
export interface NewSupplierReturn {
  supplierId: number; purchaseId: number; itemId: number | null; itemName: string; quantity: number;
  unitCost: Piastres; reason: SupplierReturnReason; returnedAt?: string; note?: string | null;
}
export interface NewSupplierPurchase {
  supplierId: number; itemId?: number | null; itemName: string; quantity: number; unitCost: Piastres;
  purchasedAt?: string; note?: string | null;
}
export interface SupplierPayment { id: number; supplierId: number; amount: Piastres; paidAt: string; note: string | null; createdAt: string }
export interface SupplierPaymentAllocation { id: number; paymentId: number; purchaseId: number; amount: Piastres }
