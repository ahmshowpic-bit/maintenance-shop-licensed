import type { ItemSearchResult } from '@shared/types/inventory';
import type { QuickRepairInput } from '@shared/types/repairs';
import { formatEgp, type Piastres } from '@/lib/money';
import { modelFromPart, problemFromPart } from './repairForm';

/** The customer a «طياري» is booked on when the owner gives no name (must match the server's default). */
export const QUICK_CUSTOMER_NAME = 'عميل طياري';

/**
 * «طياري» = a walk-in job: one part (optional) + hand work, paid now (fully or partly), delivered on the spot.
 * `price` is the value of the whole job BEFORE the extra discount. `priceEdited` / `paidEdited` / `modelEdited` say "the owner
 * typed this himself": until then they follow the part (price, model) or the total (paid), and afterwards they never move.
 */
export interface QuickFormState {
  part: ItemSearchResult | null; quantity: number;
  deviceModel: string; modelEdited: boolean;
  customerName: string; customerPhone: string; work: string; workEdited: boolean;
  price: Piastres | null; priceEdited: boolean;
  discount: Piastres | null;
  paidNow: Piastres | null; paidEdited: boolean;
}
export const emptyQuick = (): QuickFormState => ({
  part: null, quantity: 1, deviceModel: '', modelEdited: false, customerName: '', customerPhone: '', work: '', workEdited: false,
  price: null, priceEdited: false, discount: null, paidNow: null, paidEdited: false,
});

const partPrice = (f: Pick<QuickFormState, 'part' | 'quantity'>): Piastres => (f.part ? f.part.sellPrice * f.quantity : 0);

/** Choosing a part fills the device name ("شاشة SAM A14" → "SAM A14"), the work (a screen → "شاشة") and the price (the part's sell price) unless the owner already typed them. */
export function pickPart(f: QuickFormState, item: ItemSearchResult): QuickFormState {
  const next: QuickFormState = { ...f, part: item, quantity: 1 };
  if (!f.modelEdited && !f.deviceModel.trim()) next.deviceModel = modelFromPart(item);
  if (!f.workEdited && !f.work.trim()) next.work = problemFromPart(item);   // a screen → the work is «شاشة»
  if (!f.priceEdited) next.price = item.sellPrice;
  return next;
}
export function setQuantity(f: QuickFormState, quantity: number): QuickFormState {
  const next = { ...f, quantity };
  if (!f.priceEdited && f.part) next.price = partPrice(next);
  return next;
}
/** Removing the part also takes back what it filled in (name and price), as long as the owner did not type them. */
export function clearPart(f: QuickFormState): QuickFormState {
  const next: QuickFormState = { ...f, part: null, quantity: 1 };
  if (!f.modelEdited && f.part && f.deviceModel === modelFromPart(f.part)) next.deviceModel = '';
  if (!f.workEdited && f.part && f.work === problemFromPart(f.part)) next.work = '';
  if (!f.priceEdited) next.price = null;
  return next;
}

export interface QuickTotals {
  partsPrice: Piastres; price: Piastres;
  /** price below the part's price: the shortfall is booked as a discount, so the profit is the real one */
  autoDiscount: Piastres; labor: Piastres; extraDiscount: Piastres;
  total: Piastres; paid: Piastres; remaining: Piastres; cost: Piastres; profit: Piastres;
}
/** Same split the server makes (devices.service createQuick), so the numbers on screen are the numbers that get saved. */
export function quickTotals(f: QuickFormState): QuickTotals {
  const partsPrice = partPrice(f);
  const price = f.price ?? 0, extraDiscount = f.discount ?? 0;
  const total = price - extraDiscount;
  const paid = f.paidEdited ? (f.paidNow ?? 0) : total;
  const cost = f.part ? f.part.purchasePrice * f.quantity : 0;
  return {
    partsPrice, price, extraDiscount, total, paid, remaining: total - paid, cost, profit: total - cost,
    autoDiscount: Math.max(0, partsPrice - price), labor: Math.max(0, price - partsPrice),
  };
}


/** One id per quick form; retries reuse it so the job registers exactly once. */
export function newQuickRequestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `quick-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Banner lines for the payment summary: paid and remaining are always labelled separately,
 *  so a fully-paid job never reads as «مدفوع بالكامل 0». */
export function quickPaymentSummary(t: Pick<QuickTotals, 'paid' | 'remaining'>): { status: string; paidText: string; remainingText: string } {
  return {
    status: t.remaining > 0 ? 'المتبقي على العميل (آجل)' : 'مدفوع بالكامل',
    paidText: `المدفوع ${formatEgp(t.paid)}`,
    remainingText: `المتبقي ${formatEgp(t.remaining)}`,
  };
}

export const phoneDigits = (s: string): string => s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g, '');
export const MIN_PHONE_DIGITS = 7;

/** A balance needs somebody to collect it from. */

/** Same rules the API enforces, shown next to the field. The balance rule only complains once there IS a balance. */
export function validateQuick(f: QuickFormState): Record<string, string> {
  const e: Record<string, string> = {};
  const t = quickTotals(f);
  if (!f.price || f.price <= 0) e.price = 'اكتب السعر';
  if (f.part && (!Number.isInteger(f.quantity) || f.quantity < 1)) e.quantity = 'الكمية 1 على الأقل';
  else if (f.part && f.quantity > f.part.quantity) e.quantity = `المتاح ${f.part.quantity} فقط`;
  if (t.extraDiscount > t.price) e.discount = 'الخصم أكبر من السعر';
  else if (t.paid > t.total) e.paidNow = 'المدفوع أكبر من السعر بعد الخصم';
  if (t.remaining > 0) {
    const name = f.customerName.trim();
    if (!name || name === QUICK_CUSTOMER_NAME) e.customerName = 'اسم العميل مطلوب لأن عليه مبلغًا متبقيًا';
    if (phoneDigits(f.customerPhone).length < MIN_PHONE_DIGITS) e.customerPhone = 'رقم الهاتف مطلوب لأن عليه مبلغًا متبقيًا';
  }
  return e;
}

/** `matchedCustomerId` = the phone belongs to a customer we already know: link to him instead of creating another. */
export function toQuickPayload(f: QuickFormState, matchedCustomerId: number | null, clientRequestId?: string): QuickRepairInput {
  const t = quickTotals(f);
  const name = f.customerName.trim(), phone = f.customerPhone.trim() ? phoneDigits(f.customerPhone) || f.customerPhone.trim() : '';
  const customer: QuickRepairInput['customer'] = matchedCustomerId !== null ? { id: matchedCustomerId }
    : name || phone ? { ...(name ? { name } : {}), ...(phone ? { phone } : {}) } : undefined;
  return {
    ...(customer ? { customer } : {}),
    ...(f.part ? { itemId: f.part.id, quantity: f.quantity } : {}),
    deviceType: f.part?.categoryName.trim() || 'موبايل',
    deviceModel: f.deviceModel.trim() || null,
    work: f.work.trim() || null,
    price: t.price, discount: t.extraDiscount, paidNow: t.paid,
    ...(clientRequestId ? { clientRequestId } : {}),
  };
}
