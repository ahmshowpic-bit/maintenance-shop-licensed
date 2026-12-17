import { formatEgp } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';
import { REPAIR_STATUS_LABEL } from '@/lib/labels';
import type { SyncConflict, SyncLastRun, SyncProblem, SyncRecent } from '@/api/sync';

/** The wording of the sync card: which row, which column, and how a value is shown. Kept out of the card so it can be
 * checked without a screen. Money is stored in piastres; everything else is shown as it is. */
export const MONEY = new Set(['amount', 'total', 'parts_total', 'labor_cost', 'discount', 'price', 'cost_price', 'sale_price', 'paid', 'remaining']);
export const COLUMN_LABEL: Record<string, string> = {
  name: 'الاسم', phone: 'التليفون', address: 'العنوان', notes: 'ملاحظات', note: 'ملاحظة',
  problem: 'العيب', device_model: 'الموديل', device_type: 'النوع', status: 'الحالة', to_status: 'الحالة الجديدة',
  labor_cost: 'المصنعية', parts_total: 'قيمة القطع', discount: 'الخصم', total: 'الإجمالي',
  amount: 'المبلغ', quantity: 'الكمية', min_quantity: 'أقل كمية', price: 'السعر',
  cost_price: 'سعر الشراء', sale_price: 'سعر البيع', reason: 'السبب', kind: 'النوع',
  code_prefix: 'بادئة الكود', code_number: 'رقم الكود',
};
export const TABLE_LABEL: Record<string, string> = {
  repairs: 'جهاز في الإصلاح', customers: 'عميل', items: 'صنف', suppliers: 'مورد', categories: 'قسم', device_models: 'موديل',
  technicians: 'فني', repair_items: 'قطعة في جهاز', repair_payments: 'دفعة على جهاز', repair_status_history: 'تغيير حالة',
  supplier_purchases: 'فاتورة مورد', supplier_payments: 'دفعة لمورد', supplier_payment_allocations: 'توزيع دفعة',
  stock_movements: 'حركة مخزون', capital_transactions: 'حركة خزنة', profit_transactions: 'حركة أرباح',
};

/** «حاجة واحدة اتغيرت», «حاجتين اتغيروا», «٥ حاجات اتغيروا»: he reads the count, not a number next to a singular. */
export const changed = (n: number): string =>
  n === 1 ? 'فيه حاجة واحدة اتغيرت على الجهازين' : `فيه ${n === 2 ? 'حاجتين' : `${n} حاجات`} اتغيروا على الجهازين`;

export const money = (v: unknown): string => (typeof v === 'number' ? formatEgp(v) : String(v ?? ''));

/** Something that looks like a stored timestamp, so a raw ISO string never reaches the screen. */
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** What he reads instead of a column name. An unknown column never shows its own name. */
export const columnLabel = (column: string): string => COLUMN_LABEL[column] ?? 'قيمة';

/** What he reads instead of a raw stored value: money as money, a status as its name, a date as a date. */
export const shownValue = (column: string, value: unknown): string => {
  if (column === 'deleted_at') return value ? 'اتشال' : 'موجود';
  if (value === null || value === undefined || value === '') return 'فاضي';
  if (column === 'status' || column === 'to_status') return REPAIR_STATUS_LABEL[value as keyof typeof REPAIR_STATUS_LABEL] ?? String(value);
  if (MONEY.has(column)) return money(value);
  if (typeof value === 'boolean') return value ? 'آه' : 'لأ';
  if (typeof value === 'number' && /_at$/.test(column)) return String(value);
  if (typeof value === 'string' && ISO.test(value)) return formatDateTime(value);
  return String(value);
};

/**
 * The one line the card opens with, and only when something went wrong.
 *
 * The counts of what the exchange sent and received are gone with the Drive transport: they described a mechanism he does not
 * use any more, and the queue's own line (the listener, with its number) is what says sync is alive. A skipped or failed
 * exchange still speaks, because silence is exactly what cost him an afternoon.
 */
/**
 * What the last exchange did, in one line, whether it worked or not.
 *
 * It used to speak only when something went wrong, so «أعرف إزاي إنه رفع» had no answer on the screen: the only number was
 * the listener's incoming count. Now a good exchange says what left and what arrived, with the time, and the card refreshes
 * it every five seconds so the number moves while a big send is running.
 */
export const lastRunLine = (s: { last: SyncLastRun | null; problem: SyncProblem | null } | undefined): { tone: 'muted' | 'warning'; text: string } | null => {
  const problem = s?.problem ?? null;
  const last = s?.last ?? null;
  // Only a failure that is still the newest thing that happened speaks. Once an exchange has succeeded, the card shows
  // that success: a stale warning over an empty queue is exactly what made him think nothing was happening.
  if (problem && (!last || problem.at >= last.at)) {
    // A failed exchange is retried by the exchange's own tick, so the line must not read like a dead end: it says what
    // happened, that the app is retrying, and when sync last really worked — all three true. A start that never happened
    // (no readable Google link) is not being retried by anything, so it keeps the plain warning instead of promising one.
    if (problem.kind === 'skipped') return { tone: 'warning', text: `آخر مزامنة ما كملتش: ${problem.message}` };
    const worked = last ? ` آخر مرة نجحت: ${formatDateTime(last.at)}` : '';
    return { tone: 'warning', text: `${problem.message} بنجرب تاني لوحدنا.${worked}` };
  }
  if (!last) return null;
  return { tone: 'muted', text: `آخر مزامنة: اتبعت ${last.sent} للموبايل، ووصل ${last.received} من الموبايل — ${formatDateTime(last.at)}` };
};

/** Which way a change went, in the words of the device he is holding. */
/** A completed move, so the line cannot be read the wrong way round: what arrived, and what left. */
export const RECENT_DIRECTION: Record<SyncRecent['direction'], string> = { in: 'وصل من الموبايل', out: 'راح للموبايل' };

/** One line of the "what moved lately" list: the row in his words, and whether it came or went. */
export const recentLine = (r: SyncRecent): string => {
  const base = TABLE_LABEL[r.tbl] ?? 'بيانات';
  return r.label ? `${base}: ${r.label}` : base;
};

/** Which row the question is about, in his words: «جهاز في الإصلاح: DV-0001», «عميل: محمد». */
export const subject = (c: SyncConflict): string => {
  const base = TABLE_LABEL[c.tbl] ?? 'بيانات';
  return c.label ? `${base}: ${c.label}` : base;
};

/** A row the database refused has its own sentence: which row, from which device, and why. */
export const rejectedLine = (c: SyncConflict): string => c.detail ?? subject(c);

