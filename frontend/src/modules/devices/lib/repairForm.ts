import { itemLabel } from '@/lib/itemName';
import type { RepairStatus } from '@shared/types/enums';
import type { ItemSearchResult } from '@shared/types/inventory';
import type { CreateRepairInput } from '@shared/types/repairs';
import type { Piastres } from '@/lib/money';

/** One part on the new-repair form. `unitPrice === null` means "use the item's current sell price". */
export interface PartRow { key: string; itemId: number; name: string; brand?: string | null; categoryName: string; available: number; quantity: number; unitPrice: Piastres | null; defaultPrice: Piastres }

export interface RepairFormState {
  customerName: string; customerPhone: string;
  /** What is repaired. Typed by the owner, or filled from the first part chosen ("شاشة Honor X6A" → "Honor X6A"). */
  deviceModel: string;
  /** True once the owner typed the model himself: from then on choosing parts never overwrites it. */
  modelEdited: boolean;
  problem: string;
  parts: PartRow[];
  laborCost: Piastres | null; discount: Piastres | null; paidNow: Piastres | null;
  /** Always 'in_repair' for a new repair (the device was just received); it is changed later from the repair's details. */
  status: RepairStatus; notes: string;
}
export const emptyForm = (): RepairFormState => ({
  customerName: '', customerPhone: '', deviceModel: '', modelEdited: false, problem: '',
  parts: [], laborCost: null, discount: null, paidNow: null, status: 'in_repair', notes: '',
});

export const unitPriceOf = (p: PartRow): Piastres => p.unitPrice ?? p.defaultPrice;

/** Adds a part, or bumps the quantity if it is already on the list (so the same screen never appears twice by accident). */
export function addPart(parts: PartRow[], item: ItemSearchResult): PartRow[] {
  const existing = parts.find((p) => p.itemId === item.id);
  if (existing) return parts.map((p) => (p === existing ? { ...p, quantity: p.quantity + 1, available: item.quantity } : p));
  return [...parts, { key: `${item.id}-${parts.length}-${Date.now()}`, itemId: item.id, name: item.name, brand: item.brand, categoryName: item.categoryName, available: item.quantity, quantity: 1, unitPrice: null, defaultPrice: item.sellPrice }];
}

/**
 * The part's name without its category word, wherever the shop puts it: "Honor X6A شاشة" (the usual way) and "شاشة Honor X6A"
 * both give "Honor X6A". A name that IS the category word gives "".
 */
export function modelFromPart(item: Pick<ItemSearchResult, 'name' | 'categoryName'> & { brand?: string | null }): string {
  const name = item.name.trim().replace(/\s+/g, ' ');
  const cat = item.categoryName.trim();
  let model = name;
  if (cat) {
    if (name === cat) return '';
    if (name.endsWith(` ${cat}`)) model = name.slice(0, -cat.length).trim();
    else if (name.startsWith(`${cat} `)) model = name.slice(cat.length).trim();
  }
  return itemLabel(model, item.brand);   // "A15" of OPPO → "OPPO A15"
}

/**
 * The fault a part implies: a screen can only mean a screen fault, so choosing one fills "شاشة" into the fault / work box.
 * Returns '' for parts that say nothing certain (a charging port could be a dirty port or a broken one…).
 */
export function problemFromPart(item: Pick<ItemSearchResult, 'name' | 'categoryName'>): string {
  const norm = (s: string) => s.replace(/ة/g, 'ه').trim();
  return norm(item.categoryName) === 'شاشه' ? 'شاشة' : '';
}

/**
 * Choosing a part also fills the device model when the owner has not typed one, so the usual repair needs no typing
 * beyond the customer and the part. A model typed by hand is never overwritten.
 */
export function addPartToForm(f: RepairFormState, item: ItemSearchResult): RepairFormState {
  const parts = addPart(f.parts, item);
  if (f.modelEdited || f.deviceModel.trim()) return { ...f, parts };
  return { ...f, parts, deviceModel: modelFromPart(item) };
}

/** The kind of work follows the first part ("شاشة", "بطارية"…); a repair with no parts is a plain «موبايل». */
export const deviceTypeOf = (parts: Array<Pick<PartRow, 'categoryName'>>): string => parts[0]?.categoryName.trim() || 'موبايل';

export interface Totals { partsTotal: Piastres; laborCost: Piastres; discount: Piastres; total: Piastres; paidNow: Piastres; remaining: Piastres }
export function computeTotals(f: Pick<RepairFormState, 'parts' | 'laborCost' | 'discount' | 'paidNow'>): Totals {
  const partsTotal = f.parts.reduce((s, p) => s + unitPriceOf(p) * p.quantity, 0);
  const laborCost = f.laborCost ?? 0, discount = f.discount ?? 0, paidNow = f.paidNow ?? 0;
  const total = partsTotal + laborCost - discount;
  return { partsTotal, laborCost, discount, total, paidNow, remaining: total - paidNow };
}

/** Same rules the API enforces, so the owner sees the problem next to the field instead of after pressing save. */
export function validateForm(f: RepairFormState): Record<string, string> {
  const e: Record<string, string> = {};
  const t = computeTotals(f);
  if (!f.customerName.trim()) e.customerName = 'اسم العميل مطلوب';
  for (const p of f.parts) {
    if (!Number.isInteger(p.quantity) || p.quantity < 1) e[`part-${p.key}`] = 'الكمية يجب أن تكون 1 على الأقل';
    else if (p.quantity > p.available) e[`part-${p.key}`] = `المتاح ${p.available} فقط`;
  }
  if (t.discount > t.partsTotal + t.laborCost) e.discount = 'الخصم أكبر من (القطع + الأجرة)';
  if (t.total >= 0 && t.paidNow > t.total) e.paidNow = 'المدفوع أكبر من الإجمالي';
  return e;
}

export function toPayload(f: RepairFormState): CreateRepairInput {
  const phone = f.customerPhone.trim();
  return {
    customer: { name: f.customerName.trim(), ...(phone ? { phone } : {}) },
    deviceType: deviceTypeOf(f.parts),
    deviceModel: f.deviceModel.trim() || null,
    problem: f.problem.trim() || null,
    parts: f.parts.map((p) => ({ itemId: p.itemId, quantity: p.quantity, ...(p.unitPrice !== null ? { unitPrice: p.unitPrice } : {}) })),
    laborCost: f.laborCost ?? 0, discount: f.discount ?? 0, paidNow: f.paidNow ?? 0,
    status: 'in_repair', notes: f.notes.trim() || null,
  };
}
