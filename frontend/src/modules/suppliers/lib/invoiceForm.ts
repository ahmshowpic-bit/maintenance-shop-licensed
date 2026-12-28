import type { ItemKind } from '@shared/types/enums';
import type { InvoiceLineBody, NewInvoiceBody } from '@shared/types/parties';
import { parseCount } from '@/modules/inventory/lib/itemForm';
import type { Piastres } from '@/lib/money';

/** One row of the invoice grid. mode: 'empty' (nothing chosen yet) · 'item' (existing inventory item) · 'new' (will be created in the inventory). */
export interface InvoiceLine {
  key: number; mode: 'empty' | 'item' | 'new'; itemId: number | null; name: string;
  quantity: string; unitCost: Piastres | null;
  /** What the line is. An existing item keeps its own kind; a NEW line's kind decides which section it lands in. */
  kind: ItemKind;
  /** only for mode 'new' */
  categoryId: number | null; brand: string; sellPrice: Piastres | null;
}

export const emptyLine = (key: number): InvoiceLine => ({ key, mode: 'empty', itemId: null, name: '', quantity: '1', unitCost: null, kind: 'part', categoryId: null, brand: '', sellPrice: null });

export const lineFromItem = (key: number, it: { id: number; name: string; purchasePrice: Piastres; kind?: ItemKind }, quantity = 1): InvoiceLine =>
  ({ ...emptyLine(key), mode: 'item', itemId: it.id, name: it.name, kind: it.kind ?? 'part', quantity: String(quantity), unitCost: it.purchasePrice > 0 ? it.purchasePrice : null });

export const newItemLine = (key: number, name: string, categoryId: number | null, kind: ItemKind = 'part'): InvoiceLine =>
  ({ ...emptyLine(key), mode: 'new', name: name.trim(), categoryId, kind, sellPrice: kind === 'part' ? null : 0 });

/** Quantity worth ordering for a low/out item: back up to twice its minimum (at least 1). */
export const restockQuantity = (a: { quantity: number; minQuantity: number }): number => Math.max(a.minQuantity * 2 - a.quantity, 1);

export { priceWithMargin } from '@/modules/inventory/lib/itemForm';

export const lineTotal = (l: Pick<InvoiceLine, 'quantity' | 'unitCost'>): Piastres | null => {
  const q = parseCount(l.quantity);
  return typeof q === 'number' && q >= 1 && l.unitCost !== null ? q * l.unitCost : null;
};
export const filledLines = (lines: InvoiceLine[]): InvoiceLine[] => lines.filter((l) => l.mode !== 'empty');
export const invoiceTotal = (lines: InvoiceLine[]): Piastres => filledLines(lines).reduce((s, l) => s + (lineTotal(l) ?? 0), 0);

const qtyOf = (l: Pick<InvoiceLine, 'quantity'>): number => { const q = parseCount(l.quantity); return typeof q === 'number' ? q : 0; };

/** Merge `line` into an existing row of the same inventory item (quantities added). Returns that row's key, or null if none. */
function mergeSame(lines: InvoiceLine[], line: InvoiceLine, exceptKey: number | null): { lines: InvoiceLine[]; key: number } | null {
  if (line.mode !== 'item') return null;
  const same = lines.find((l) => l.mode === 'item' && l.itemId === line.itemId && l.key !== exceptKey);
  if (!same) return null;
  const merged = lines.map((l) => (l.key === same.key ? { ...l, quantity: String(qtyOf(same) + (qtyOf(line) || 1)) } : l));
  return { lines: exceptKey === null ? merged : merged.filter((l) => l.key !== exceptKey), key: same.key };
}

/**
 * Add a line coming from a chip. The same inventory item twice becomes ONE line (quantities added); otherwise the first empty
 * row is reused instead of leaving a hole. Returns the new rows and the key of the row that now holds the item (to focus it).
 */
export function addLine(lines: InvoiceLine[], line: InvoiceLine): { lines: InvoiceLine[]; key: number } {
  const merged = mergeSame(lines, line, null);
  if (merged) return merged;
  const empty = lines.find((l) => l.mode === 'empty');
  return empty
    ? { lines: lines.map((l) => (l.key === empty.key ? { ...line, key: empty.key } : l)), key: empty.key }
    : { lines: [...lines, line], key: line.key };
}

/** The user picked `line` inside row `rowKey`: it takes that row's place — unless the item is already on another row, then they merge. */
export function pickInto(lines: InvoiceLine[], rowKey: number, line: InvoiceLine): { lines: InvoiceLine[]; key: number } {
  const merged = mergeSame(lines, line, rowKey);
  return merged ?? { lines: lines.map((l) => (l.key === rowKey ? { ...line, key: rowKey } : l)), key: rowKey };
}

export interface LineErrors { item?: string; quantity?: string; unitCost?: string; categoryId?: string; sellPrice?: string }
export interface InvoiceErrors { lines: Record<number, LineErrors>; paidNow?: string; general?: string }

export function validateInvoice(lines: InvoiceLine[], paidNow: Piastres | null): InvoiceErrors {
  const e: InvoiceErrors = { lines: {} };
  const used = filledLines(lines);
  if (used.length === 0) e.general = 'أضف صنفاً واحداً على الأقل';
  for (const l of used) {
    const le: LineErrors = {};
    const q = parseCount(l.quantity);
    if (typeof q !== 'number' || q < 1) le.quantity = 'كمية صحيحة';
    if (l.unitCost === null) le.unitCost = 'السعر مطلوب';
    if (l.mode === 'new') {
      if (!l.name.trim()) le.item = 'اسم الصنف مطلوب';
      // A tool or a consumable is not sold to a customer, so it needs neither a category nor a sell price.
      if (l.kind === 'part') {
        if (l.categoryId === null) le.categoryId = 'اختر التصنيف';
        if (l.sellPrice === null) le.sellPrice = 'سعر البيع مطلوب';
      }
    }
    if (Object.keys(le).length) e.lines[l.key] = le;
  }
  if ((paidNow ?? 0) > invoiceTotal(lines)) e.paidNow = 'المدفوع أكبر من قيمة الفاتورة';
  return e;
}
export const hasErrors = (e: InvoiceErrors): boolean => !!e.general || !!e.paidNow || Object.keys(e.lines).length > 0;

/** Assumes validateInvoice found no errors. Empty rows are dropped. */
export function toInvoiceBody(lines: InvoiceLine[], paidNow: Piastres | null, note: string): NewInvoiceBody {
  const body: InvoiceLineBody[] = filledLines(lines).map((l) => ({
    ...(l.mode === 'item' ? { itemId: l.itemId as number } : {
      newItem: {
        name: l.name.trim(), brand: l.brand.trim() || null, sellPrice: l.kind === 'part' ? (l.sellPrice as number) : 0,
        kind: l.kind, ...(l.kind === 'part' ? { categoryId: l.categoryId as number } : {}),
      },
    }),
    kind: l.kind,
    quantity: parseCount(l.quantity) as number, unitCost: l.unitCost as number,
  }));
  return { lines: body, paidNow: paidNow ?? 0, note: note.trim() || null };
}

/** Items bought from this supplier before, newest first, with the cost he charged last time (for quick re-ordering). */
export function previousItems(purchases: Array<{ itemId: number | null; itemName: string; itemBrand?: string | null; unitCost: Piastres; purchasedAt: string }>, limit = 8) {
  const seen = new Map<number, { itemId: number; name: string; brand: string | null; purchasePrice: Piastres }>();
  for (const p of [...purchases].sort((a, b) => b.purchasedAt.localeCompare(a.purchasedAt))) {
    if (p.itemId !== null && !seen.has(p.itemId)) seen.set(p.itemId, { itemId: p.itemId, name: p.itemName, brand: p.itemBrand ?? null, purchasePrice: p.unitCost });
  }
  return [...seen.values()].slice(0, limit);
}

/** The invoice split by destination: what goes to المخزن (parts) and what goes to الأدوات (tools + consumables). */
export function invoiceSplit(lines: InvoiceLine[]): { partsTotal: Piastres; partsCount: number; toolsTotal: Piastres; toolsCount: number } {
  const used = filledLines(lines);
  const parts = used.filter((l) => l.kind === 'part');
  const tools = used.filter((l) => l.kind !== 'part');
  return {
    partsTotal: parts.reduce((s, l) => s + (lineTotal(l) ?? 0), 0), partsCount: parts.length,
    toolsTotal: tools.reduce((s, l) => s + (lineTotal(l) ?? 0), 0), toolsCount: tools.length,
  };
}
