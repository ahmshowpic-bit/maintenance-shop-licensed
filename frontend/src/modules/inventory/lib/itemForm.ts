import type { ItemCondition, ItemOrigin } from '@shared/types/enums';
import type { CreateInventoryItem, InventoryItem, UpdateInventoryItem } from '@shared/types/inventory';
import type { Piastres } from '@/lib/money';

/** What the form holds while the owner types (money already parsed to piastres, counts kept as text until saved). */
export interface ItemFormState {
  name: string; categoryId: number | null; brand: string; internalCode: string; minQuantity: string;
  purchasePrice: Piastres | null; sellPrice: Piastres | null; condition: ItemCondition; origin: ItemOrigin | '';
  screenType: string; hasFrame: '' | 'yes' | 'no'; notes: string; models: string[]; openingQuantity: string;
}

export const emptyItemForm = (categoryId: number | null = null): ItemFormState => ({
  name: '', categoryId, brand: '', internalCode: '', minQuantity: '1', purchasePrice: null, sellPrice: null,
  condition: 'new', origin: '', screenType: '', hasFrame: '', notes: '', models: [], openingQuantity: '',
});

export const formFromItem = (it: InventoryItem): ItemFormState => ({
  name: it.name, categoryId: it.categoryId, brand: it.brand ?? '', internalCode: it.internalCode ?? '', minQuantity: String(it.minQuantity),
  purchasePrice: it.purchasePrice, sellPrice: it.sellPrice, condition: it.condition, origin: it.origin ?? '',
  screenType: it.screenType ?? '', hasFrame: it.hasFrame == null ? '' : it.hasFrame ? 'yes' : 'no', notes: it.notes ?? '',
  models: (it.compatibleModels ?? []).map((m) => m.name), openingQuantity: '',
});

/** "12" → 12 · "" → null · "1.5" / "-2" / "abc" → 'invalid'. Arabic digits accepted. */
export function parseCount(text: string): number | null | 'invalid' {
  const t = text.trim().replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  if (t === '') return null;
  return /^\d{1,7}$/.test(t) ? Number(t) : 'invalid';
}

export type ItemFormErrors = Partial<Record<'name' | 'categoryId' | 'purchasePrice' | 'sellPrice' | 'minQuantity' | 'openingQuantity', string>>;

export function validateItemForm(f: ItemFormState, mode: 'create' | 'edit'): ItemFormErrors {
  const e: ItemFormErrors = {};
  if (!f.name.trim()) e.name = 'اسم الصنف مطلوب';
  if (f.categoryId === null) e.categoryId = 'اختر التصنيف';
  if (f.purchasePrice === null) e.purchasePrice = 'سعر الجملة مطلوب';
  if (f.sellPrice === null) e.sellPrice = 'سعر البيع مطلوب';
  if (parseCount(f.minQuantity) === 'invalid') e.minQuantity = 'أدخل عدداً صحيحاً';
  if (mode === 'create' && parseCount(f.openingQuantity) === 'invalid') e.openingQuantity = 'أدخل عدداً صحيحاً';
  return e;
}

const orNull = (s: string): string | null => (s.trim() === '' ? null : s.trim());

/** Assumes validateItemForm returned no errors. Screen-only fields are sent as null when the category is not a screen. */
export function toItemPayload(f: ItemFormState, isScreen: boolean): CreateInventoryItem {
  const min = parseCount(f.minQuantity);
  return {
    name: f.name.trim(), categoryId: f.categoryId as number, brand: orNull(f.brand), internalCode: orNull(f.internalCode),
    minQuantity: typeof min === 'number' ? min : 1, purchasePrice: f.purchasePrice as number, sellPrice: f.sellPrice as number,
    condition: f.condition, origin: f.origin === '' ? null : f.origin,
    screenType: isScreen ? orNull(f.screenType) : null, hasFrame: isScreen && f.hasFrame !== '' ? f.hasFrame === 'yes' : null,
    notes: orNull(f.notes), compatibleModels: f.models,
  };
}
export const toCreatePayload = (f: ItemFormState, isScreen: boolean): CreateInventoryItem => {
  const open = parseCount(f.openingQuantity);
  return { ...toItemPayload(f, isScreen), ...(typeof open === 'number' && open > 0 ? { openingQuantity: open } : {}) };
};
export const toUpdatePayload = (f: ItemFormState, isScreen: boolean): UpdateInventoryItem => toItemPayload(f, isScreen);

/** Adds a compatible model name (trim, no empty, no duplicates ignoring case). */
export function addModel(models: string[], raw: string): string[] {
  const name = raw.trim();
  if (!name || models.some((m) => m.toLowerCase() === name.toLowerCase())) return models;
  return [...models, name];
}

/** Suggested sell price = cost + margin %, rounded to a whole pound. */
export const priceWithMargin = (cost: Piastres, percent: number): Piastres => Math.round((cost * (1 + percent / 100)) / 100) * 100;

/** "Honor X6A شاشة": the company, the first compatible model, then the category (the way the shop names its parts). Empty until there is something to build it from. */
export function suggestName(categoryName: string | undefined, f: Pick<ItemFormState, 'brand' | 'models'>): string {
  const brand = f.brand.trim();
  const model = f.models[0]?.trim() ?? '';
  if (!categoryName || (!brand && !model)) return '';
  const head = model && brand && !model.toLowerCase().includes(brand.toLowerCase()) ? `${brand} ${model}` : model || brand;
  return `${head} ${categoryName}`.trim();
}

export const SCREEN_TYPES = ['OLED', 'AMOLED', 'LCD', 'Incell', 'TFT'];

const norm = (t: string): string => t.trim().toLowerCase().replace(/\s+/g, ' ');

/** Words that make a DIFFERENT product when added to a model name: "A17" is not "A17 Pro". */
const VARIANT_WORDS = new Set([
  'pro', 'plus', 'lite', 'max', 'ultra', 'mini', 'neo', 'fe', 'note', 'prime', 'power', 'edge', 'play', 'go', 'se', 'air',
  's', 'c', 'i', 'x', 'e', '4g', '5g', 'new', 'جديد', 'بلس', 'برو', 'لايت', 'ماكس',
]);

const tokens = (t: string): string[] => norm(t).split(/[\s\-_/.,()+]+/).filter(Boolean);

/**
 * Do two names point at the same product? Compared by WHOLE words, never by pieces of a word:
 * "C3" matches "C3" and "شاشة REALME C3", but NOT "C30S" (a different model that merely starts with the same letters).
 * One name may be inside the other (the shop often writes "شاشة OPPO A17" and later just "A17"), but only when the
 * extra words are plain labels - an extra variant word such as Pro / Plus / 5G / S makes it another product.
 */
export function sameModelName(a: string, b: string): boolean {
  const ta = tokens(a); const tb = tokens(b);
  if (!ta.length || !tb.length) return false;
  if (ta.join(' ') === tb.join(' ')) return true;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  for (let i = 0; i + short.length <= long.length; i++) {
    if (short.every((w, k) => long[i + k] === w)) {
      const extra = [...long.slice(0, i), ...long.slice(i + short.length)];
      return !extra.some((w) => VARIANT_WORDS.has(w));
    }
  }
  return false;
}

/**
 * Items that are probably the SAME product as the one being typed: same brand AND same category AND the same model
 * name (see sameModelName). "A17" of SAMSUNG and "A17" of OPPO are different products, so they never match.
 * Without a brand typed yet nothing can be called a duplicate (see sameNameOtherBrands for the gentle hint).
 */
export function findDuplicates<T extends { name: string; brand: string | null; categoryId: number }>(
  candidates: T[], f: { name: string; brand: string; categoryId: number | null },
): T[] {
  const brand = norm(f.brand);
  if (norm(f.name).length < 2 || !brand || f.categoryId === null) return [];
  return candidates.filter((c) => c.categoryId === f.categoryId && norm(c.brand ?? '') === brand && sameModelName(c.name, f.name));
}

/** Same category and a matching name, but another company (or none): only useful as a "pick the company" nudge while no brand is typed. */
export function sameNameOtherBrands<T extends { name: string; brand: string | null; categoryId: number }>(
  candidates: T[], f: { name: string; categoryId: number | null },
): T[] {
  if (norm(f.name).length < 2 || f.categoryId === null) return [];
  return candidates.filter((c) => c.categoryId === f.categoryId && sameModelName(c.name, f.name));
}
