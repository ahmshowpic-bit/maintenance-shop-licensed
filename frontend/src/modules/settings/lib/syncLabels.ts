import { formatEgp } from '@/lib/money';
import { formatDateTime, formatTime } from '@/lib/dates';
import { REPAIR_STATUS_LABEL } from '@/lib/labels';
import { visibleSessionProblem } from './sessionState';
import type { BootstrapStatus, SyncConflict, SyncLastRun, SyncProblem } from '@/api/sync';

/** The wording of the sync card: which row, which column, and how a value is shown. Kept out of the card so it can be
 * checked without a screen. Money is stored in piastres; everything else is shown as it is. */
export const MONEY = new Set(['amount', 'total', 'parts_total', 'labor_cost', 'discount', 'price', 'cost_price', 'sale_price', 'paid', 'remaining']);
export const COLUMN_LABEL: Record<string, string> = {
  name: 'الاسم', phone: 'الهاتف', address: 'العنوان', notes: 'ملاحظات', note: 'ملاحظة',
  problem: 'العيب', device_model: 'الموديل', device_type: 'النوع', status: 'الحالة', to_status: 'الحالة الجديدة',
  labor_cost: 'المصنعية', parts_total: 'قيمة القطع', discount: 'الخصم', total: 'الإجمالي',
  amount: 'المبلغ', quantity: 'الكمية', min_quantity: 'أقل كمية', price: 'السعر',
  cost_price: 'سعر الشراء', sale_price: 'سعر البيع', reason: 'السبب', kind: 'النوع',
  code_prefix: 'بادئة الكود', code_number: 'رقم الكود', repair_number: 'رقم العملية', received_at: 'وقت الاستلام', delivered_at: 'وقت التسليم', created_at: 'وقت التسجيل', updated_at: 'آخر تعديل', is_quick: 'عملية طياري', warranty_days: 'الضمان بالأيام',
};
export const TABLE_LABEL: Record<string, string> = {
  repairs: 'جهاز في الإصلاح', customers: 'عميل', items: 'صنف', suppliers: 'مورد', categories: 'قسم', device_models: 'موديل',
  technicians: 'فني', repair_items: 'قطعة في جهاز', repair_payments: 'دفعة على جهاز', repair_status_history: 'تغيير حالة',
  supplier_purchases: 'فاتورة مورد', supplier_payments: 'دفعة لمورد', supplier_payment_allocations: 'توزيع دفعة',
  stock_movements: 'حركة مخزون', capital_transactions: 'حركة خزنة', profit_transactions: 'حركة أرباح',
};

/** «حاجة واحدة اتغيرت», «حاجتين اتغيروا», «٥ حاجات اتغيروا»: he reads the count, not a number next to a singular. */
export const changed = (n: number): string =>
  n === 1 ? 'تغيّر سجل واحد على الجهازين' : n === 2 ? 'تغيّر سجلان على الجهازين' : `تغيّرت ${n} سجلات على الجهازين`;

export const money = (v: unknown): string => (typeof v === 'number' ? formatEgp(v) : String(v ?? ''));

/** Something that looks like a stored timestamp, so a raw ISO string never reaches the screen. */
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** What he reads instead of a column name. An unknown column never shows its own name. */
export const columnLabel = (column: string): string => COLUMN_LABEL[column] ?? 'قيمة';

/** What he reads instead of a raw stored value: money as money, a status as its name, a date as a date. */
export const shownValue = (column: string, value: unknown): string => {
  if (column === 'deleted_at') return value ? 'محذوف' : 'موجود';
  if (value === null || value === undefined || value === '') return 'فارغ';
  if (column === 'status' || column === 'to_status') return REPAIR_STATUS_LABEL[value as keyof typeof REPAIR_STATUS_LABEL] ?? String(value);
  if (MONEY.has(column)) return money(value);
  if (typeof value === 'boolean') return value ? 'نعم' : 'لا';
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
export const lastRunLine = (s: { last: SyncLastRun | null; problem: SyncProblem | null; signedIn?: boolean; grantLinked?: boolean; needsReauth?: boolean; bootstrap?: BootstrapStatus | null } | undefined): { tone: 'muted' | 'warning'; text: string } | null => {
  let problem = s?.problem ?? null;
  // Linked + verified + phone connected: a transient session failure is
  // recovering by itself in the background; it must never read as re-link.
  problem = visibleSessionProblem(problem, {
    signedIn: s?.signedIn !== false, bootstrapState: s?.bootstrap?.state,
    peerOnline: s?.bootstrap?.peerOnline, reconciling: s?.bootstrap?.reconciling,
    grantLinked: s?.grantLinked, needsReauth: s?.needsReauth,
    lastExchangeAt: s?.bootstrap?.lastExchangeAt, peerLastSeenAt: s?.bootstrap?.peerLastSeenAt,
  });
  const last = s?.last ?? null;
  // Only a failure that is still the newest thing that happened speaks. Once an exchange has succeeded, the card shows
  // that success: a stale warning over an empty queue is exactly what made him think nothing was happening.
  if (problem && (!last || problem.at >= last.at)) {
    // A failed exchange is retried by the exchange's own tick, so the line must not read like a dead end: it says what
    // happened, that the app is retrying, and when sync last really worked — all three true. A start that never happened
    // (no readable Google link) is not being retried by anything, so it keeps the plain warning instead of promising one.
    if (problem.kind === 'skipped') return { tone: 'warning', text: `لم تكتمل آخر محاولة مزامنة: ${problem.message}` };
    const shown = s?.bootstrap?.sharedLastExchangeAt ?? s?.bootstrap?.lastExchangeAt;
    const worked = shown ? ` آخر مزامنة ناجحة: ${formatDateTime(shown)}.` : '';
    return { tone: 'warning', text: `${problem.message} ستُعاد المحاولة تلقائيًا.${worked}` };
  }
  // One time on both devices: the later of this device's exchange and the other device's, so the two cards agree.
  const at = s?.bootstrap?.sharedLastExchangeAt ?? s?.bootstrap?.lastExchangeAt;
  if (!at) return null; // attempts/local cycles never count; peer-activity line tells the truth
  return { tone: 'muted', text: `آخر مزامنة: ${formatDateTime(at)}.` };
};

/** Which row the question is about, in his words: «جهاز في الإصلاح: DV-0001», «عميل: محمد». */
export const subject = (c: SyncConflict): string => {
  const base = TABLE_LABEL[c.tbl] ?? 'بيانات';
  return c.label ? `${base}: ${c.label}` : base;
};

/** A row the database refused has its own sentence: which row, from which device, and why. */
export const rejectedLine = (c: SyncConflict): string => c.detail ?? subject(c);


/** The linking/transfer state in one heading and one plain sentence. A machine `detail` word is never shown raw. */
export const bootstrapLine = (b: BootstrapStatus | null | undefined): { tone: 'ok' | 'warn' | 'muted'; title: string; text: string } | null => {
  if (!b) return null;
  if (b.detail === 'waiting-phone-changes') return {
    tone: 'muted', title: 'بانتظار تغييرات الهاتف', text: '',
  };
  if (b.reconciling || b.detail === 'owing-reconcile') return {
    tone: 'muted', title: 'جارٍ مطابقة البيانات', text: '',
  };
  switch (b.state) {
    case 'unpaired':
      return { tone: 'warn', title: 'الهاتف غير مربوط', text: '' };
    case 'pairing':
      return { tone: 'muted', title: 'بانتظار الهاتف', text: '' };
    case 'bootstrapping':
      // Phone closed mid-transfer: paused and waiting, never a sending spinner
      // aimed at a shut phone. Resumes by itself when the phone reopens.
      if (b.transferPaused) return {
        tone: 'warn', title: 'الهاتف غير متصل', text: '',
      };
      return {
        tone: 'muted', title: 'جارٍ الإرسال إلى الهاتف', text: '',
      };
    case 'verifying':
      return { tone: 'muted', title: 'جارٍ التحقق', text: '' };
    case 'verified':
      if (b.detail === 'pairing-expired') return { tone: 'warn', title: 'انتهت صلاحية كود الربط', text: '' };
      if (b.detail === 'pairing-attempts') return { tone: 'warn', title: 'أُغلق كود الربط', text: '' };
      return { tone: 'ok', title: 'المزامنة تعمل', text: '' };
    case 'verify-failed':
      return { tone: 'warn', title: 'لم يكتمل النقل إلى الهاتف', text: '' };
    case 'fenced':
      return { tone: 'warn', title: 'المحل مربوط بحاسوب آخر', text: '' };
    default:
      return null;
  }
};

/** «الكود شغال لحد ٨:٠٥ م — فاضل ٧ دقايق», or that it already ended. Null when there is no usable expiry. */
export const pairingExpiryLine = (expiresAt: string | null | undefined, now: Date = new Date()): string | null => {
  if (!expiresAt) return null;
  const end = new Date(expiresAt).getTime();
  if (Number.isNaN(end)) return null;
  const leftMs = end - now.getTime();
  if (leftMs <= 0) return 'انتهت صلاحية هذا الكود. اعرض كودًا جديدًا.';
  const minutes = Math.ceil(leftMs / 60_000);
  const left = minutes === 1 ? 'تبقّت دقيقة واحدة' : minutes === 2 ? 'تبقّت دقيقتان' : `تبقّت ${minutes} دقائق`;
  return `الكود صالح حتى ${formatTime(expiresAt)} — ${left}.`;
};

/** Phone presence, from its heartbeat only: connected now, or offline with last seen. Never guessed from progress. */
export const peerPresenceLine = (b: BootstrapStatus | null | undefined): string | null => {
  if (!b) return null;
  if (b.peerOnline === true) return 'الهاتف متصل الآن.';
  if (b.peerOnline === false && b.peerLastSeenAt) return `آخر نشاط للهاتف: ${formatDateTime(b.peerLastSeenAt)}.`;
  return null;
};
