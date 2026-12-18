import { ITEM_CONDITION_LABEL, ITEM_ORIGIN_LABEL } from '@shared/types/enums';
import { formatEgp, type Piastres } from '@/lib/money';
import { addModel, parseCount, validateItemForm, type ItemFormState } from './itemForm';

/** «صنف جديد» step by step: same 5 steps, rules and payload as the Android app (the payload is the classic form's own toCreatePayload). */
export const ITEM_STEP_NAMES = ['التصنيف', 'الشركة والاسم', 'الأسعار', 'تفاصيل إضافية', 'المراجعة'] as const;
export const ITEM_STEP_COUNT = ITEM_STEP_NAMES.length;
export const IS_CATEGORY = 0, IS_NAME = 1, IS_PRICES = 2, IS_EXTRA = 3, IS_REVIEW = 4;

export const ITEM_MSG = {
  chooseCategory: 'اختر التصنيف للمتابعة', nameRequired: 'اكتب اسم الصنف للمتابعة', costRequired: 'اكتب سعر الجملة للمتابعة', sellRequired: 'اكتب سعر البيع للمتابعة',
  openingInt: 'الكمية الموجودة يجب أن تكون عددًا صحيحًا', minInt: 'الحد الأدنى يجب أن يكون عددًا صحيحًا',
} as const;

/** Why «التالي» is disabled on this step (null = it can move on). Android's blockedNote. */
export function blockedNote(step: number, f: ItemFormState): string | null {
  if (step === IS_CATEGORY) return f.categoryId === null ? ITEM_MSG.chooseCategory : null;
  if (step === IS_NAME) return f.name.trim() ? null : ITEM_MSG.nameRequired;
  if (step === IS_PRICES) {
    if (f.purchasePrice === null) return ITEM_MSG.costRequired;
    if (f.sellPrice === null) return ITEM_MSG.sellRequired;
    if (parseCount(f.openingQuantity) === 'invalid') return ITEM_MSG.openingInt;
    return null;
  }
  if (step === IS_EXTRA) return parseCount(f.minQuantity) === 'invalid' ? ITEM_MSG.minInt : null;
  return Object.values(validateItemForm(f, 'create'))[0] ?? null;      // review: the full validation, as the save does
}

/** A model still being typed counts as entered when the owner moves on or saves. */
export const withPendingModel = (f: ItemFormState, pending: string): ItemFormState => (pending.trim() ? { ...f, models: addModel(f.models, pending) } : f);

export type ProfitView = { kind: 'none' } | { kind: 'profit' | 'loss' | 'zero'; amount: Piastres; percent: number | null };
/** Green profit / red loss per piece once both prices are typed. */
export function profitView(f: Pick<ItemFormState, 'purchasePrice' | 'sellPrice'>): ProfitView {
  if (f.purchasePrice === null || f.sellPrice === null) return { kind: 'none' };
  const d = f.sellPrice - f.purchasePrice;
  const percent = f.purchasePrice > 0 ? Math.round((d / f.purchasePrice) * 100) : null;
  return { kind: d > 0 ? 'profit' : d < 0 ? 'loss' : 'zero', amount: Math.abs(d), percent };
}

export function itemReviewRows(f: ItemFormState, categoryName: string | undefined): Array<{ label: string; value: string; ltr?: boolean }> {
  const dash = '—';
  const open = parseCount(f.openingQuantity);
  const rows: Array<{ label: string; value: string; ltr?: boolean }> = [
    { label: 'التصنيف', value: categoryName ?? dash },
    { label: 'الشركة', value: f.brand.trim() || dash },
    { label: 'الاسم', value: f.name.trim() || dash },
    { label: 'سعر الجملة', value: f.purchasePrice === null ? dash : formatEgp(f.purchasePrice) },
    { label: 'سعر البيع', value: f.sellPrice === null ? dash : formatEgp(f.sellPrice) },
    { label: 'الكمية الموجودة', value: typeof open === 'number' && open > 0 ? String(open) : '0' },
    { label: 'الموديلات المتوافقة', value: f.models.length ? f.models.join(' ، ') : dash },
  ];
  if (f.screenType) rows.push({ label: 'نوع الشاشة', value: f.screenType });
  if (f.hasFrame) rows.push({ label: 'الإطار', value: f.hasFrame === 'yes' ? 'بإطار' : 'بدون إطار' });
  rows.push({ label: 'الحالة', value: ITEM_CONDITION_LABEL[f.condition] });
  if (f.origin) rows.push({ label: 'الأصل', value: ITEM_ORIGIN_LABEL[f.origin] });
  rows.push({ label: 'الحد الأدنى للتنبيه', value: f.minQuantity.trim() || '1' });
  if (f.internalCode.trim()) rows.push({ label: 'الكود الداخلي', value: f.internalCode.trim(), ltr: true });
  if (f.notes.trim()) rows.push({ label: 'ملاحظات', value: f.notes.trim() });
  return rows;
}
