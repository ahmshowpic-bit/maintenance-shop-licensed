import { formatEgp } from '@/lib/money';
import { formatDateTime, formatTime } from '@/lib/dates';
import { REPAIR_STATUS_LABEL } from '@/lib/labels';
import { visibleSessionProblem } from './sessionState';
import type { BootstrapStatus, SyncConflict, SyncLastRun, SyncProblem, SyncRecent, SyncReviewEntry } from '@/api/sync';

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
export const lastRunLine = (s: { last: SyncLastRun | null; problem: SyncProblem | null; signedIn?: boolean; bootstrap?: BootstrapStatus | null } | undefined): { tone: 'muted' | 'warning'; text: string } | null => {
  let problem = s?.problem ?? null;
  // Linked + verified + phone connected: a transient session failure is
  // recovering by itself in the background; it must never read as re-link.
  problem = visibleSessionProblem(problem, {
    signedIn: s?.signedIn !== false, bootstrapState: s?.bootstrap?.state,
    peerOnline: s?.bootstrap?.peerOnline, reconciling: s?.bootstrap?.reconciling,
  });
  const last = s?.last ?? null;
  // Only a failure that is still the newest thing that happened speaks. Once an exchange has succeeded, the card shows
  // that success: a stale warning over an empty queue is exactly what made him think nothing was happening.
  if (problem && (!last || problem.at >= last.at)) {
    // A failed exchange is retried by the exchange's own tick, so the line must not read like a dead end: it says what
    // happened, that the app is retrying, and when sync last really worked — all three true. A start that never happened
    // (no readable Google link) is not being retried by anything, so it keeps the plain warning instead of promising one.
    if (problem.kind === 'skipped') return { tone: 'warning', text: `لم تكتمل آخر مزامنة: ${problem.message}` };
    const worked = last ? ` آخر مزامنة ناجحة: ${formatDateTime(last.at)}.` : '';
    return { tone: 'warning', text: `${problem.message} ستُعاد المحاولة تلقائيًا.${worked}` };
  }
  if (!last) return null;
  return { tone: 'muted', text: `آخر مزامنة: أُرسل ${last.sent} إلى الهاتف، ووصل ${last.received} منه — ${formatDateTime(last.at)}.` };
};

/** Which way a change went, in the words of the device he is holding. */
/** A completed move, so the line cannot be read the wrong way round: what arrived, and what left. */
export const RECENT_DIRECTION: Record<SyncRecent['direction'], string> = { in: 'وصل من الهاتف', out: 'أُرسل إلى الهاتف' };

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


/** The linking/transfer state in one heading and one plain sentence. A machine `detail` word is never shown raw. */
export const bootstrapLine = (b: BootstrapStatus | null | undefined): { tone: 'ok' | 'warn' | 'muted'; title: string; text: string } | null => {
  if (!b) return null;
  if (b.detail === 'waiting-phone-changes') return {
    tone: 'muted', title: 'جارٍ إرسال تغييرات الهاتف قبل مطابقة البيانات',
    text: 'لن تُستبدل بيانات الهاتف قبل وصول تغييراته إلى هذا الحاسوب وتأكيد استلامها. أبقِ الجهازين مفتوحين.',
  };
  if (b.reconciling || b.detail === 'owing-reconcile') return {
    tone: 'muted', title: 'جارٍ مطابقة البيانات',
    text: 'وُجد اختلاف بين بيانات الجهازين، وتتم مطابقته تلقائيًا على بيانات هذا الحاسوب. أبقِ الجهازين مفتوحين حتى تنتهي المطابقة.',
  };
  switch (b.state) {
    case 'unpaired':
      return { tone: 'warn', title: 'الهاتف غير مربوط', text: 'اربط حساب Google من البطاقة أعلاه، ثم اعرض كود الربط وأدخله على الهاتف الجديد. في أول مرة تُنقل بيانات المحل إلى الهاتف تلقائيًا.' };
    case 'pairing':
      return { tone: 'muted', title: 'بانتظار الهاتف', text: 'أدخل الكود الظاهر هنا على الهاتف الجديد. عند وصوله تُرسل بيانات المحل تلقائيًا، ولا يمكن التعديل على الهاتف حتى يكتمل الاستلام والتحقق.' };
    case 'bootstrapping':
      // Phone closed mid-transfer: paused and waiting, never a sending spinner
      // aimed at a shut phone. Resumes by itself when the phone reopens.
      if (b.transferPaused) return {
        tone: 'warn', title: 'النقل في الانتظار — الهاتف غير متصل',
        text: 'النقل الأول متوقف مؤقتًا لأن الهاتف غير متصل. افتح التطبيق على الهاتف وسيستكمل النقل تلقائيًا من حيث توقف، دون أي خطوة أخرى.',
      };
      return {
        tone: 'muted', title: 'جارٍ إرسال بيانات المحل إلى الهاتف الجديد',
        text: 'جارٍ إرسال البيانات إلى الهاتف. أبقِ الجهازين متصلين بالإنترنت حتى يكتمل النقل والتحقق.',
      };
    case 'verifying':
      return { tone: 'muted', title: 'جارٍ التحقق مما وصل إلى الهاتف', text: 'تُقارن البيانات الواصلة إلى الهاتف بما هو موجود هنا سجلًا بسجل. لا يمكن التعديل على الهاتف حتى يكتمل التحقق.' };
    case 'verified':
      if (b.detail === 'pairing-expired') return { tone: 'warn', title: 'انتهت صلاحية كود الربط', text: 'انتهى الكود قبل إدخاله على الهاتف. اعرض كودًا جديدًا عند الاستعداد.' };
      if (b.detail === 'pairing-attempts') return { tone: 'warn', title: 'أُغلق كود الربط', text: 'أُدخل كود خاطئ عدة مرات، فأُغلق هذا الكود. اعرض كودًا جديدًا عند الاستعداد.' };
      return { tone: 'ok', title: 'المزامنة جاهزة وتم التحقق منها', text: 'هذا الحاسوب هو المرجع، وتتنقل التغييرات بينه وبين الهاتف المربوط تلقائيًا.' };
    case 'verify-failed':
      return { tone: 'warn', title: 'لم يكتمل النقل إلى الهاتف', text: 'ما وصل إلى الهاتف لا يطابق ما هو موجود هنا، لذا يبقى التعديل على الهاتف مقفلًا وبيانات الحاسوب كما هي. أعد ربط الهاتف، وإذا تكرر الأمر تواصل مع الدعم.' };
    case 'fenced':
      return { tone: 'warn', title: 'هذا الحاسوب ليس الحاسوب المربوط', text: 'المحل مربوط بحاسوب آخر، فلن يرسل هذا الجهاز أو يستقبل شيئًا. إذا كان هذا حاسوبك بعد تهيئة أو استبدال، أدخل كود الاسترجاع المحفوظ خارج الجهاز لاستعادة الربط هنا.' };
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

/** Which device a value came from, in his words. An unknown author (an internal id) is never shown. */
const authorWord = (author: string | null | undefined): string =>
  author === 'pc' ? 'من الحاسوب' : author === 'android' || author === 'phone' ? 'من الهاتف' : '';

/** One side of a review entry as he reads it: a plain value, or «الاسم: محمد، التليفون: …» for several fields. */
export const reviewValue = (column: string | null, raw: string | null): string => {
  if (raw === null || raw === '') return 'فارغ';
  if (raw === '(deleted)') return 'محذوف';
  if (raw === '(delete)') return 'طلب حذف';
  if (raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      const parts = Object.entries(obj)
        .filter(([k, v]) => k !== 'id' && !k.endsWith('_id') && k !== 'code_prefix' && v !== null && v !== '')
        .map(([k, v]) => `${columnLabel(k)}: ${shownValue(k, v)}`);
      if (parts.length) return parts.join('، ');
    } catch { /* not JSON after all: fall through and show it as text */ }
  }
  if (column) {
    // a stored number for a money column arrives as text; show it as money, like everywhere else
    const n = Number(raw);
    return shownValue(column, MONEY.has(column) && raw.trim() !== '' && !Number.isNaN(n) ? n : raw);
  }
  return raw;
};

const REVIEW_REASON: Record<string, string> = {
  'same-field': 'تغيّر الحقل نفسه على الجهازين، فبقيت القيمة التي وصلت أولًا',
  'delete-vs-edit': 'حُذف من جهاز أثناء تعديله على الآخر، فبقي محذوفًا وحُفظ التعديل هنا',
  'edit-vs-delete': 'عُدّل بعد حذفه، فبقي محذوفًا وحُفظ التعديل هنا',
  'ledger-erase': 'لا يمكن حذف حركة مالية، فبقيت كما هي',
  'ledger-rewrite': 'لا يمكن تغيير حركة مالية بعد تسجيلها، فبقيت كما هي',
  'delivery-stands': 'بقي التسليم الذي حدث فعلًا',
};

/** One review-log entry: what it is about, why, what stayed and what did not. Nothing here needs an answer. */
export const reviewLine = (e: SyncReviewEntry): { title: string; why: string; kept: string; lost: string } => {
  const base = TABLE_LABEL[e.tbl] ?? 'بيانات';
  const title = e.column ? `${base} — ${columnLabel(e.column)}` : base;
  const keptFrom = authorWord(e.keptAuthor);
  const lostFrom = authorWord(e.lostAuthor);
  return {
    title,
    why: REVIEW_REASON[e.reason] ?? 'حدث تعارض بين الجهازين، والقيمة الباقية والقيمة غير المطبقة محفوظتان هنا',
    kept: `القيمة الباقية${keptFrom ? ` (${keptFrom})` : ''}: ${reviewValue(e.column, e.kept)}`,
    lost: `القيمة غير المطبقة${lostFrom ? ` (${lostFrom})` : ''}: ${reviewValue(e.column, e.lost)}`,
  };
};

/** Phone presence, from its heartbeat only: connected now, or offline with last seen. Never guessed from progress. */
export const peerPresenceLine = (b: BootstrapStatus | null | undefined): string | null => {
  if (!b) return null;
  if (b.peerOnline === true) return 'الهاتف متصل الآن.';
  if (b.peerOnline === false && b.peerLastSeenAt) return `آخر نشاط للهاتف: ${formatDateTime(b.peerLastSeenAt)}.`;
  return null;
};
