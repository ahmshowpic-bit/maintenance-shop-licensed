import { describe, expect, it } from 'vitest';
import type { ReportSummary } from '../../shared/types/reports';
import { buildReportHtml, dailyChartSvg, FONT_MARKER, reportFileName, reportWhatsAppText, periodText } from '../src/modules/reports/lib/reportHtml';

const report = (over: Partial<ReportSummary> = {}): ReportSummary => ({
  period: { kind: 'month', from: '2026-09-30T21:00:00.000Z', to: '2026-10-31T22:00:00.000Z', days: 31 },
  repairs: { received: 60, delivered: 51, sales: 2_174_000, partsCost: 1_372_000, operationProfit: 802_000, collected: 1_866_000 },
  treasury: { capital: { deposits: 2_000_000, withdrawals: 0, stockSpend: 2_942_000 }, profit: { earned: 599_000, withdrawn: 0, transferred: 0 } },
  daily: [{ day: '2026-10-01', received: 2, collected: 50_000, profit: 10_000 }, { day: '2026-10-02', received: 1, collected: 90_000, profit: 40_000 }],
  topItems: [{ itemId: 1, name: 'شاشة <b>A14</b>', brand: null, quantity: 3, revenue: 150_000, profit: 60_000 }],
  stock: { distinctItems: 110, totalPieces: 186, inventoryValue: 3_814_000, outOfStock: 9, lowStock: 44 },
  lowStock: [{ itemId: 2, name: 'IPHONE 13', quantity: 0, minQuantity: 1, stockStatus: 'out' }],
  debtors: [{ customerId: 1, name: 'احمد "ياسر"', outstanding: 55_000, repairsCount: 3 }],
  supplierDebts: [{ supplierId: 1, name: 'مورد & شركاه', outstanding: 1_512_500 }],
  ...over,
});
const shop = { name: 'المتخصص', phone: '01000000013', address: 'اسيوط الفتح' };
const now = new Date('2026-10-31T19:40:00.000Z');

describe('report PDF page', () => {
  const html = buildReportHtml(report(), shop, now);

  it('is one self-contained document: no scripts, no remote resources, a strict CSP, the font marker for the main process', () => {
    expect(html).toContain("default-src 'none'");
    expect(html).toContain(FONT_MARKER);
    expect(html.toLowerCase()).not.toContain('<script');
    expect(html).not.toContain('http://');
    expect(html).not.toContain('https://');
    expect(html).not.toContain('<link');
  });

  it('shows the clear labels instead of "على الفواتير" / "المسجَّلة في الدفتر", with the numbers', () => {
    for (const t of ['قيمة الفواتير', 'الربح المتوقع من الفواتير', 'المحصّل فعليًا', 'الربح الداخل في الأرباح', 'كيف تُقرأ الأرقام؟']) expect(html).toContain(t);
    expect(html).not.toContain('على الفواتير)');
    expect(html).not.toContain('المسجَّلة في الدفتر');
    for (const n of ['21,740 ج.م', '8,020 ج.م', '18,660 ج.م', '5,990 ج.م', '60', '51']) expect(html).toContain(n);
    expect(html).toContain('المتخصص');
    expect(html).toContain('اسيوط الفتح');
    expect(html).toContain('FixManager');
    expect(html).not.toContain('برنامج المتخصص');
  });

  it('escapes every piece of data text (names with < > & ")', () => {
    expect(html).not.toContain('<b>A14</b>');
    expect(html).toContain('شاشة &lt;b&gt;A14&lt;/b&gt;');
    expect(html).toContain('احمد &quot;ياسر&quot;');
    expect(html).toContain('مورد &amp; شركاه');
  });

  it('prints an empty state instead of an empty table', () => {
    const empty = buildReportHtml(report({ topItems: [], debtors: [], supplierDebts: [], lowStock: [], daily: [] }), shop, now);
    for (const t of ['لم تُستخدم قطع في هذه الفترة', 'لا توجد مبالغ متبقية', 'لا توجد مستحقات', 'لا توجد نواقص', 'لا توجد أيام']) expect(empty).toContain(t);
  });

  it('names the period by Cairo days (the end is the day BEFORE the exclusive limit)', () => {
    expect(periodText(report())).toBe('هذا الشهر · من 2026-10-01 إلى 2026-10-31');
    expect(reportFileName(report())).toBe('تقرير-هذا الشهر-2026-10-01-إلى-2026-10-31');
    const day = report({ period: { kind: 'today', from: '2026-10-30T22:00:00.000Z', to: '2026-10-31T22:00:00.000Z', days: 1 } });
    expect(periodText(day)).toBe('اليوم · 2026-10-31');
    expect(reportFileName(day)).toBe('تقرير-اليوم-2026-10-31');
  });

  it('daily chart: two bars per day, the first day on the right', () => {
    const svg = dailyChartSvg(report().daily);
    expect((svg.match(/<rect/g) ?? []).length).toBe(4);
    const xs = [...svg.matchAll(/<rect x="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect(xs[0]! > xs[2]!).toBe(true);
    expect(dailyChartSvg([])).toBe('');
  });

  it('WhatsApp text: short, with the main figures', () => {
    const t = reportWhatsAppText(report(), 'المتخصص');
    for (const x of ['المتخصص', '21,740 ج.م', '18,660 ج.م', '5,990 ج.م', 'PDF']) expect(t).toContain(x);
    expect(t.length < 600).toBe(true);
  });
});
