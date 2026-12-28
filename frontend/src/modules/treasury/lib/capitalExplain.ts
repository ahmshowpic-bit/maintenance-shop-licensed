import { REPAIR_STATUS_LABEL } from '@shared/types/enums';
import type { CapitalFacts, CapitalRepairRow } from '@shared/types/reports';
import { CAPITAL_KIND_LABEL } from '@shared/types/treasury';
import { formatDate } from '@/lib/dates';
import { formatEgp, type Piastres } from '@/lib/money';

/** One operation behind a line: a device and its customer, a supplier invoice, a deposit, a stock count… `amount` is signed (the same direction as the line). */
export interface ExplainItem { key: string; title: string; detail: string; amount: Piastres | null; /** repair id to open, when the item is a device */ repairId?: number }

/** One recorded cause of the gap between the capital and what the shop holds. `amount` is signed: + makes the shop hold MORE than the capital, − makes it hold LESS. */
export interface ExplainLine {
  id: 'owner' | 'supplier' | 'customers' | 'stockAdjust' | 'priceChange' | 'tools' | 'other';
  amount: Piastres; title: string; hint: string; items: ExplainItem[]; /** operations that exist but were not listed (the biggest / newest are shown) */ more: number;
}

export interface CapitalExplain {
  /** drawer + goods − capital (the same number the screen shows as a surplus / deficit). */
  gap: Piastres;
  /** Money the records say really entered the shop (deposits − withdrawals + profit transfers ± corrections + opening stock). */
  recordedIn: Piastres;
  lines: ExplainLine[];
  /** The capital that matches the recorded money, offered only when the records show MORE money put in than the capital says. */
  suggestedCapital: Piastres | null;
}

const device = (r: CapitalRepairRow): string => `${r.deviceCode}${r.deviceModel ? ` · ${r.deviceModel}` : ''}`;

function repairItem(r: CapitalRepairRow): ExplainItem {
  const who = r.customerName ?? 'بدون اسم';
  const status = `${REPAIR_STATUS_LABEL[r.status]}${r.deleted ? ' · محذوف' : ''}`;
  const money = `تكلفة القطع ${formatEgp(r.partsUsed)}، اتحصّل منها ${formatEgp(r.collected)}`;
  let why: string;
  if (r.net < 0) why = r.remaining > 0 ? `ناقص ${formatEgp(-r.net)}، وباقي على العميل ${formatEgp(r.remaining)}` : `العميل دفع كل المطلوب، لكن سعر الصيانة أو الخصم أقل من تكلفة القطع بـ ${formatEgp(-r.net)}`;
  else why = `اتحصّل أكتر بـ ${formatEgp(r.net)} من قطع المخزون المستخدمة (قطع من برّه المخزون)`;
  return { key: `r${r.repairId}`, title: `${device(r)} — ${who}`, detail: `${status} · ${money} · ${why}`, amount: r.net, repairId: r.repairId };
}

/**
 * Splits «what the shop holds − the capital» into causes taken from the recorded operations, and names the operations (device + customer,
 * supplier invoice, deposit, stock count…), so the program — not the owner — says where a surplus came from or where a deficit went.
 * The lines always add up to the gap exactly:
 *   owner        recorded money put in − the capital number the owner typed
 *   supplier     goods taken from suppliers that are not paid yet (on the shelf, but the money never left the drawer)
 *   customers    repairs whose parts left the shelf but whose cost did not come back to the drawer (or the other way round)
 *   stockAdjust  stock counts (جرد) that added or removed pieces
 *   priceChange  items whose purchase price was edited after their stock was booked
 *   other        what no operation ties to (should normally be zero)
 */
export function explainCapitalGap(f: CapitalFacts, target: Piastres | null): CapitalExplain | null {
  if (target === null) return null;
  const held = f.drawer + f.stock + (f.tools ?? 0);
  const recordedIn = f.owner.total + f.opening.total;
  const ownerDiff = recordedIn - target;
  const other = held - (recordedIn + f.supplier.total + f.customers.total + f.stockAdjust.total + f.priceChange.total);
  const lines: ExplainLine[] = [];

  if (ownerDiff !== 0) {
    const ops: ExplainItem[] = [
      ...f.owner.rows.map((r): ExplainItem => ({ key: `o${r.id}`, title: `${CAPITAL_KIND_LABEL[r.kind]} · ${formatDate(r.createdAt)}`, detail: r.note ?? '', amount: r.amount })),
      ...f.opening.rows.map((r): ExplainItem => ({ key: `p${r.itemId}`, title: `مخزون افتتاحي: ${r.itemName}`, detail: `${r.quantity} قطعة`, amount: r.value })),
    ];
    lines.push({ id: 'owner', amount: ownerDiff, items: ops, more: f.owner.more + f.opening.more,
      title: ownerDiff > 0 ? 'مبالغ دخلت المحل أكثر من رأس المال المحدد' : 'رأس المال المحدد أكبر من المبالغ المسجلة',
      hint: ownerDiff > 0
        ? `المسجل أنه دخل المحل ${formatEgp(recordedIn)} (هذه العمليات)، ورأس المال المحدد ${formatEgp(target)}.`
        : `المسجل أنه دخل المحل ${formatEgp(recordedIn)} فقط (هذه العمليات). إذا أدخلت مبلغًا ولم تسجله فسجّله إيداعًا، أو خفّض رأس المال.` });
  }
  if (f.supplier.total > 0) lines.push({ id: 'supplier', amount: f.supplier.total, more: f.supplier.more,
    title: 'بضاعة من الموردين لم تُسدد بعد',
    hint: 'البضاعة في المخزون لكن مبلغها لم يخرج من الدرج. ليست من أموالك، وستُخصم عند السداد للمورد.',
    items: f.supplier.rows.map((r): ExplainItem => ({ key: `s${r.purchaseId}`, title: `${r.supplierName} — ${r.itemName} ×${r.quantity}`,
      detail: `فاتورة ${formatDate(r.purchasedAt)} · قيمتها ${formatEgp(r.total)}${r.paid > 0 ? `، دُفع ${formatEgp(r.paid)}` : '، لم يُدفع منها شيء'}`, amount: r.remaining })) });
  if (f.customers.total !== 0 || f.customers.rows.length > 0) {
    if (f.customers.total !== 0) lines.push({ id: 'customers', amount: f.customers.total, more: f.customers.more, items: f.customers.rows.map(repairItem),
      title: f.customers.total < 0 ? 'أجهزة استُخدمت لها قطع من المخزون ولم تعد تكلفتها إلى الدرج' : 'تحصيل صيانة أكبر من تكلفة قطع المخزون المستخدمة',
      hint: f.customers.total < 0 ? 'خرجت القطع من المخزون لكن تكلفتها لم تعد كلها إلى الدرج. ما لم يدفعه العميل بعد سيعود عند السداد.' : 'غالبًا أجهزة استُخدمت لها قطع من خارج المخزون، فدخلت تكلفتها الدرج دون أن تنقص من المخزون.' });
  }
  if (f.stockAdjust.total !== 0) lines.push({ id: 'stockAdjust', amount: f.stockAdjust.total, more: f.stockAdjust.more,
    title: f.stockAdjust.total > 0 ? 'جرد زاد كميات في المخزون' : 'جرد أنقص كميات من المخزون',
    hint: 'كل حركة جرد تغيّر قيمة المخزون دون أن تحرّك الدرج. إذا كان النقص فقدًا أو بيعًا غير مسجل، فهذا موضعه.',
    items: f.stockAdjust.rows.map((r): ExplainItem => ({ key: `a${r.movementId}`, title: `${r.itemName} ${r.quantity > 0 ? '+' : '−'}${Math.abs(r.quantity)}`, detail: `${formatDate(r.createdAt)}${r.note ? ` · ${r.note}` : ''}`, amount: r.value })) });
  if (f.priceChange.total !== 0) lines.push({ id: 'priceChange', amount: f.priceChange.total, more: f.priceChange.more,
    title: f.priceChange.total > 0 ? 'أصناف عُدّل سعر شرائها بالزيادة' : 'أصناف عُدّل سعر شرائها بالنقص',
    hint: 'يُقيّم المخزون بسعر الشراء الحالي، فأي تعديل في السعر بعد الشراء يغيّر القيمة دون حركة مالية.',
    items: f.priceChange.rows.map((r): ExplainItem => ({ key: `c${r.itemId}`, title: `${r.itemName} (${r.quantity} قطعة)`, detail: 'سعر الشراء الحالي مختلف عن سعر الحركات المسجلة', amount: r.value })) });
  if ((f.tools ?? 0) > 0) lines.push({ id: 'tools', amount: f.tools, items: [], more: 0,
    title: 'أدوات ومستلزمات في المحل',
    hint: 'الأدوات والمواد الاستهلاكية محسوبة بقيمتها بسعر الشراء. مش من ضمن قيمة المخزون (ليها قسمها)، لكنها بضاعة موجودة في المحل، فبتتحسب هنا.' });
  if (other !== 0) lines.push({ id: 'other', amount: other, items: [], more: 0,
    title: 'فرق غير مرتبط بعملية مسجلة', hint: 'لم يجد البرنامج عملية تفسّر هذا الفرق (مثلًا صنف حُذف وله رصيد، أو شراء نقدي سُجل بمبلغ مختلف). راجع حركات المخزون وسجل الدرج.' });

  return { gap: held - target, recordedIn, lines, suggestedCapital: ownerDiff > 0 ? recordedIn : null };
}
