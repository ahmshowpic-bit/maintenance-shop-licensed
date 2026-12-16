/**
 * The words the owner reads when a row cannot be applied. Kept in one place so the card on the computer and the phone say
 * the same thing: which row, which device it came from, and why — never a SQLite message and never a column name.
 */
import type { Row } from './merge';

const TABLE_LABEL: Record<string, string> = {
  repairs: 'جهاز في الإصلاح', customers: 'عميل', items: 'صنف', suppliers: 'مورد', categories: 'قسم', device_models: 'موديل',
  item_compatible_models: 'موديل بيشتغل على الصنف', technicians: 'فني', repair_items: 'قطعة في جهاز',
  repair_payments: 'دفعة على جهاز', repair_status_history: 'تغيير حالة', supplier_purchases: 'فاتورة مورد',
  supplier_payments: 'دفعة لمورد', supplier_payment_allocations: 'توزيع دفعة', stock_movements: 'حركة مخزون',
  capital_transactions: 'حركة خزنة', profit_transactions: 'حركة أرباح',
};

/** The other device, in the words he uses for it. */
export const deviceWord = (peer: string | null | undefined): string =>
  peer === 'phone' || peer === 'android' ? 'الموبايل' : peer === 'pc' || peer === 'windows' ? 'الكمبيوتر' : (peer ? peer : 'الجهاز التاني');

/** How the row is named: the same values the questions use. */
export function rowLabel(tbl: string, row: Row | null): string {
  if (!row) return '';
  const s = (k: string): string => (typeof row[k] === 'string' ? (row[k] as string) : row[k] === null || row[k] === undefined ? '' : String(row[k]));
  if (tbl === 'repairs') return [s('code_prefix'), s('code_number') || s('device_code')].filter(Boolean).join('') || s('device_model');
  if (['customers', 'suppliers', 'items', 'technicians', 'device_models', 'categories'].includes(tbl)) return s('name');
  if (tbl === 'supplier_payments' || tbl === 'repair_payments') return s('amount');
  if (tbl === 'supplier_purchases') return s('invoice_number') || s('id');
  return '';
}

/**
 * Why the database refused the row, in his words. The column names inside a SQLite message are ours, not his, so each
 * shape we know is translated; anything else falls back to a plain sentence rather than a raw error.
 */
export function rejectionReason(tbl: string, message: string): string {
  const m = message.toLowerCase();
  const cols = (): string => (message.match(/failed:\s*(.+)$/i)?.[1] ?? '').trim();
  if (m.includes('unique')) {
    const c = cols();
    if (c.includes('internal_code')) return 'فيه صنف تاني بنفس الكود';
    if (c.includes('name_norm')) return 'فيه سجل تاني بنفس الاسم';
    if (c.includes('payment_id') && c.includes('purchase_id')) return 'الدفعة متوزعة على الفاتورة دي قبل كده بمبلغ تاني';
    if (tbl === 'items' || tbl === 'device_models' || tbl === 'categories') return 'فيه سجل تاني بنفس الاسم';
    return 'السجل ده موجود عندك بالفعل';
  }
  if (m.includes('check')) {
    if (m.includes('quantity') || tbl === 'items') return 'الكمية هتبقى بالسالب: البيع وصل قبل الشراء';
    if (m.includes('amount')) return 'المبلغ مش مقبول';
    return 'القيمة مش مقبولة عندك';
  }
  // our own trigger refusals carry a code; he needs the reason, not the code
  if (m.includes('profit_overdraw')) return 'السحب أكبر من رصيد الأرباح على الجهاز اللي بيستقبل — هيتطبّق لما توصل الحركة اللي موّلت الرصيد';
  if (m.includes('not null')) return 'فيه خانة مطلوبة فاضية';
  if (m.includes('foreign key')) return 'السجل اللي بيتكلم عنه مش موجود عندك';
  return 'مقدرتش أطبّق السطر';
}

/** The sentence the card shows: which row, from which device, and why. */
export function rejectionDetail(a: { tbl: string; peer?: string | null; row: Row | null; message: string }): string {
  const label = rowLabel(a.tbl, a.row);
  const what = `${TABLE_LABEL[a.tbl] ?? 'سجل'}${label ? ` «${label}»` : ''}`;
  return `${what} جاي من ${deviceWord(a.peer)} ومقدرتش يتطبق: ${rejectionReason(a.tbl, a.message)}`;
}
