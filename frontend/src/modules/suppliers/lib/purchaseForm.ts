import type { NewPurchaseBody } from '@shared/types/parties';
import { parseCount } from '@/modules/inventory/lib/itemForm';
import type { Piastres } from '@/lib/money';

export interface PurchaseFormState {
  itemId: number | null; itemName: string; quantity: string; unitCost: Piastres | null; paidNow: Piastres | null; note: string;
}
export const emptyPurchaseForm = (): PurchaseFormState => ({ itemId: null, itemName: '', quantity: '1', unitCost: null, paidNow: null, note: '' });

/** quantity × unit cost in piastres, or null while either is missing/invalid. */
export function purchaseTotal(f: Pick<PurchaseFormState, 'quantity' | 'unitCost'>): Piastres | null {
  const q = parseCount(f.quantity);
  return typeof q === 'number' && q >= 1 && f.unitCost !== null ? q * f.unitCost : null;
}

export type PurchaseErrors = Partial<Record<'itemName' | 'quantity' | 'unitCost' | 'paidNow', string>>;

export function validatePurchase(f: PurchaseFormState): PurchaseErrors {
  const e: PurchaseErrors = {};
  if (f.itemId === null && !f.itemName.trim()) e.itemName = 'اختر صنفاً من المخزون أو اكتب اسمه';
  const q = parseCount(f.quantity);
  if (typeof q !== 'number' || q < 1) e.quantity = 'أدخل كمية صحيحة (1 أو أكثر)';
  if (f.unitCost === null) e.unitCost = 'أدخل سعر الوحدة';
  const total = purchaseTotal(f);
  if (total !== null && (f.paidNow ?? 0) > total) e.paidNow = 'المدفوع أكبر من قيمة الفاتورة';
  return e;
}

/** Assumes validatePurchase returned no errors. With an inventory item the server takes its name and receives the stock. */
export function toPurchaseBody(f: PurchaseFormState): NewPurchaseBody {
  return {
    ...(f.itemId !== null ? { itemId: f.itemId } : { itemName: f.itemName.trim() }),
    quantity: parseCount(f.quantity) as number, unitCost: f.unitCost as number, paidNow: f.paidNow ?? 0, note: f.note.trim() || null,
  };
}
