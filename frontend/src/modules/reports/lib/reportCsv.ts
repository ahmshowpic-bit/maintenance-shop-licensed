import { itemLabel } from '@/lib/itemName';
import type { ReportSummary } from '@shared/types/reports';
import { PERIOD_LABEL } from '@shared/types/reports';

const egp = (p: number): string => (p / 100).toFixed(2);
const cell = (v: string | number): string => {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const line = (...cols: Array<string | number>): string => cols.map(cell).join(',');

/** A CSV the owner can open in Excel (UTF-8 with BOM so Arabic shows correctly). Money in pounds with 2 decimals. */
export function buildReportCsv(s: ReportSummary): string {
  const day = (iso: string) => new Date(iso).toISOString().slice(0, 10);
  const out: string[] = [
    line('التقرير', PERIOD_LABEL[s.period.kind], `${day(s.period.from)} → ${day(s.period.to)}`), '',
    line('الصيانة'),
    line('عمليات مستلمة', s.repairs.received), line('عمليات مسلّمة', s.repairs.delivered), line('المبيعات', egp(s.repairs.sales)),
    line('تكلفة القطع', egp(s.repairs.partsCost)), line('ربح العمليات', egp(s.repairs.operationProfit)), line('المحصَّل', egp(s.repairs.collected)), '',
    line('حركة رأس المال'), line('إيداعات', egp(s.treasury.capital.deposits)), line('سحوبات', egp(s.treasury.capital.withdrawals)), line('مشتريات ودفعات موردين', egp(s.treasury.capital.stockSpend)), '',
    line('حركة الأرباح'), line('أرباح محصَّلة', egp(s.treasury.profit.earned)), line('سحوبات أرباح', egp(s.treasury.profit.withdrawn)), line('محوَّل لرأس المال', egp(s.treasury.profit.transferred)), '',
    line('اليوم', 'عمليات مستلمة', 'المحصَّل', 'الربح'),
    ...s.daily.map((d) => line(d.day, d.received, egp(d.collected), egp(d.profit))), '',
    line('أكثر القطع استخداماً', 'الكمية', 'المبيعات', 'الربح'),
    ...s.topItems.map((i) => line(itemLabel(i.name, i.brand), i.quantity, egp(i.revenue), egp(i.profit))), '',
    line('عملاء عليهم مبالغ', 'المتبقي'), ...s.debtors.map((c) => line(c.name, egp(c.outstanding))), '',
    line('مستحقات الموردين', 'المتبقي'), ...s.supplierDebts.map((x) => line(x.name, egp(x.outstanding))), '',
    line('نواقص المخزون', 'الكمية', 'الحد الأدنى'), ...s.lowStock.map((a) => line(itemLabel(a.name, a.brand), a.quantity, a.minQuantity)),
  ];
  return `\uFEFF${out.join('\r\n')}\r\n`;
}

export function downloadCsv(filename: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
