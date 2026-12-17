import { formatEgp } from '@/lib/money';
import { formatDateTime, formatTime } from '@/lib/dates';
import { REPAIR_STATUS_LABEL } from '@/lib/labels';
import type { BootstrapStatus, SyncConflict, SyncLastRun, SyncProblem, SyncRecent, SyncReviewEntry } from '@/api/sync';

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


/** The linking/transfer state in one heading and one plain sentence. A machine `detail` word is never shown raw. */
export const bootstrapLine = (b: BootstrapStatus | null | undefined): { tone: 'ok' | 'warn' | 'muted'; title: string; text: string } | null => {
  if (!b) return null;
  switch (b.state) {
    case 'unpaired':
      return { tone: 'warn', title: 'الموبايل مش مربوط', text: 'اربط حساب Google من الكارت اللي فوق، وبعدين اعرض كود ربط واكتبه على الموبايل الجديد. أول مرة، بيانات المحل كلها هتروح للموبايل لوحدها.' };
    case 'pairing':
      return { tone: 'muted', title: 'مستنيين الموبايل', text: 'اكتب الكود اللي ظاهر هنا على الموبايل الجديد. أول ما يوصله، بيانات المحل هتتبعت له لوحدها، والموبايل مش هيقدر يعدّل حاجة لحد ما يستلمها كلها ويتأكد منها.' };
    case 'bootstrapping':
      return {
        tone: 'muted', title: 'بنبعت بيانات المحل للموبايل الجديد',
        text: b.chunksTotal > 0
          ? `البيانات اتجهزت في ${b.chunksTotal} ${b.chunksTotal === 1 ? 'جزء' : 'أجزاء'}، والموبايل بيستلمها دلوقتي. سيب الجهازين على النت لحد ما يخلص ويتأكد إن اللي وصله زي اللي هنا بالظبط.`
          : 'البيانات بتتجهز وتتبعت للموبايل دلوقتي. سيب الجهازين على النت لحد ما يخلص ويتأكد إن اللي وصله زي اللي هنا بالظبط.',
      };
    case 'verifying':
      return { tone: 'muted', title: 'بنتأكد من اللي وصل الموبايل', text: 'بنقارن اللي وصل الموبايل باللي هنا سجل سجل. الموبايل مش هيقدر يعدّل حاجة لحد ما التأكيد يخلص.' };
    case 'verified':
      if (b.detail === 'pairing-expired') return { tone: 'warn', title: 'كود الربط خلص وقته', text: 'الكود اللي كان ظاهر انتهى قبل ما الموبايل يكتبه. اعرض كود جديد لما تكون جاهز.' };
      if (b.detail === 'pairing-attempts') return { tone: 'warn', title: 'اتقفل كود الربط', text: 'اتكتب كود غلط كذا مرة، فاتقفل الكود ده. اعرض كود جديد لما تكون جاهز.' };
      return { tone: 'ok', title: 'المزامنة جاهزة ومتأكد منها', text: 'الكومبيوتر ده هو المرجع، والتغييرات بتتحرك بينه وبين الموبايل المربوط لوحدها.' };
    case 'verify-failed':
      return { tone: 'warn', title: 'النقل للموبايل ما كملش', text: 'اللي وصل الموبايل ما طلعش زي اللي هنا، فالموبايل لسه مقفول للتعديل وبيانات الكومبيوتر زي ما هي. جرّب تربط الموبايل من جديد، ولو اتكررت كلّم الدعم.' };
    case 'fenced':
      return { tone: 'warn', title: 'الكومبيوتر ده مش هو المربوط', text: 'المحل مربوط بكومبيوتر تاني، فالجهاز ده مش هيبعت ولا يستلم حاجة. لو ده كومبيوترك بعد فورمات أو تغيير، اكتب كود الاسترجاع اللي كتبته بره الجهاز عشان ترجع الربط هنا.' };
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
  if (leftMs <= 0) return 'الكود ده خلص وقته. اعرض كود جديد.';
  const minutes = Math.ceil(leftMs / 60_000);
  const left = minutes === 1 ? 'فاضل دقيقة واحدة' : minutes === 2 ? 'فاضل دقيقتين' : `فاضل ${minutes} دقايق`;
  return `الكود شغال لحد ${formatTime(expiresAt)} — ${left}.`;
};

/** Which device a value came from, in his words. An unknown author (an internal id) is never shown. */
const authorWord = (author: string | null | undefined): string =>
  author === 'pc' ? 'من الكومبيوتر' : author === 'android' || author === 'phone' ? 'من الموبايل' : '';

/** One side of a review entry as he reads it: a plain value, or «الاسم: محمد، التليفون: …» for several fields. */
export const reviewValue = (column: string | null, raw: string | null): string => {
  if (raw === null || raw === '') return 'فاضي';
  if (raw === '(deleted)') return 'اتشال';
  if (raw === '(delete)') return 'طلب الشيل';
  if (raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      const parts = Object.entries(obj).map(([k, v]) => `${columnLabel(k)}: ${shownValue(k, v)}`);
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
  'same-field': 'نفس الحاجة اتغيرت على الجهازين، فاللي وصل الأول هو اللي فضل',
  'delete-vs-edit': 'اتشالت من جهاز وكانت بتتعدل على التاني، ففضلت متشالة والتعديل محفوظ هنا',
  'edit-vs-delete': 'اتعدلت بعد ما اتشالت، ففضلت متشالة والتعديل محفوظ هنا',
  'ledger-erase': 'حركة فلوس ما ينفعش تتمسح، ففضلت زي ما هي',
  'ledger-rewrite': 'حركة فلوس ما ينفعش تتغير بعد ما اتسجلت، ففضلت زي ما هي',
  'delivery-stands': 'التسليم اللي حصل فعلًا هو اللي فضل',
};

/** One review-log entry: what it is about, why, what stayed and what did not. Nothing here needs an answer. */
export const reviewLine = (e: SyncReviewEntry): { title: string; why: string; kept: string; lost: string } => {
  const base = TABLE_LABEL[e.tbl] ?? 'بيانات';
  const title = e.column ? `${base} — ${columnLabel(e.column)}` : base;
  const keptFrom = authorWord(e.keptAuthor);
  const lostFrom = authorWord(e.lostAuthor);
  return {
    title,
    why: REVIEW_REASON[e.reason] ?? 'حصل تعارض بين الجهازين، واللي فضل واللي ما اتطبقش محفوظين هنا',
    kept: `اللي فضل${keptFrom ? ` (${keptFrom})` : ''}: ${reviewValue(e.column, e.kept)}`,
    lost: `اللي ما اتطبقش${lostFrom ? ` (${lostFrom})` : ''}: ${reviewValue(e.column, e.lost)}`,
  };
};
