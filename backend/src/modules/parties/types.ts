import type { Piastres } from '../../core/utils/money';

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
}
export interface NewSupplierPurchase {
  supplierId: number; itemId?: number | null; itemName: string; quantity: number; unitCost: Piastres;
  purchasedAt?: string; note?: string | null;
}
export interface SupplierPayment { id: number; supplierId: number; amount: Piastres; paidAt: string; note: string | null; createdAt: string }
export interface SupplierPaymentAllocation { id: number; paymentId: number; purchaseId: number; amount: Piastres }
