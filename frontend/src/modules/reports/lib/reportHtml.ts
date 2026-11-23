import { itemLabel } from '@/lib/itemName';
import { formatEgp } from '@/lib/money';
import { cairoDay } from '@/modules/treasury/lib/range';
import { PERIOD_LABEL, type ReportSummary } from '@shared/types/reports';
import { REPORT_LOGO } from './reportLogo';

/**
 * The PDF / WhatsApp report: ONE self-contained HTML page (inline CSS, inline SVG chart, no scripts, no network) that the desktop app's main
 * process prints to an A4 PDF. Pure function of the report data, so it can be tested; every piece of text that comes from the data is escaped.
 * The main process swaps FONT_MARKER for the bundled Cairo font, so the PDF looks the same on every PC.
 */
export const FONT_MARKER = '/*FONT_FACES*/';
/** The program's name, shown in the header and footer of every PDF (the shop's own name is the report's owner, not the brand). */
export const BRAND = 'FixManager';

/** The logo + program name, top corner of the header. */
export function brandHtml(): string {
  return `<div class="brand"><img src="${REPORT_LOGO}" width="34" height="34" alt=""><div><b>Fix<i>Manager</i></b><small>REPAIR · STOCK · PROFIT</small></div></div>`;
}
/** The line at the bottom of the last page. */
export function footHtml(shopName: string): string {
  return `<div class="foot"><span>${esc(shopName)}</span><span>تم إنشاء التقرير تلقائياً من برنامج <b class="fx">${BRAND}</b></span></div>`;
}

export interface ReportShop { name: string; phone: string; address: string }

export const esc = (v: string | number): string => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));

/** First and last Cairo day the report covers ("to" is the start of the day AFTER the last one). */
export function reportDays(s: ReportSummary): { from: string; to: string } {
  return { from: cairoDay(Date.parse(s.period.from)), to: cairoDay(Date.parse(s.period.to) - 1) };
}
export const periodText = (s: ReportSummary): string => {
  const d = reportDays(s);
  return d.from === d.to ? `${PERIOD_LABEL[s.period.kind]} · ${d.from}` : `${PERIOD_LABEL[s.period.kind]} · من ${d.from} إلى ${d.to}`;
};
/** A file name for the PDF, e.g. "تقرير-هذا الشهر-2026-10-01-إلى-2026-10-31". */
export function reportFileName(s: ReportSummary): string {
  const d = reportDays(s);
  return `تقرير-${PERIOD_LABEL[s.period.kind]}-${d.from === d.to ? d.from : `${d.from}-إلى-${d.to}`}`;
}

/** The short message that goes with the PDF on WhatsApp. */
export function reportWhatsAppText(s: ReportSummary, shopName: string): string {
  return [
    `📊 تقرير ${shopName.trim() || 'المحل'}`,
    `الفترة: ${periodText(s)}`,
    `• عمليات مستلمة: ${s.repairs.received} · مسلّمة: ${s.repairs.delivered}`,
    `• قيمة الفواتير: ${formatEgp(s.repairs.sales)}`,
    `• اتحصّل فعلاً: ${formatEgp(s.repairs.collected)}`,
    `• الربح اللي دخل: ${formatEgp(s.treasury.profit.earned)}`,
    'التقرير الكامل في ملف الـ PDF 📎',
  ].join('\n');
}

export const CSS = `
${FONT_MARKER}
@page { size: A4; margin: 0; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: 'ShopCairo', 'Segoe UI', Tahoma, sans-serif; font-size: 12px; line-height: 1.6; color: #1b2236; background: #fff; direction: rtl; }
.hero { background: linear-gradient(135deg, #151b36 0%, #2f55d4 100%); color: #fff; padding: 18px 28px 16px; border-radius: 0 0 18px 18px; }
.hero .top { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
.hero h1 { font-size: 24px; font-weight: 800; line-height: 1.25; margin-top: 1px; }
.hero .shop { font-size: 14px; font-weight: 700; opacity: .96; margin-top: 3px; }
.hero .meta { font-size: 11px; opacity: .85; margin-top: 3px; }
.hero .side { text-align: end; display: flex; flex-direction: column; align-items: flex-end; }
.brand { display: flex; align-items: center; gap: 9px; direction: ltr; margin-bottom: 12px; }
.brand img { display: block; border-radius: 9px; }
.brand b { display: block; font-size: 18px; font-weight: 800; line-height: 1.1; letter-spacing: .2px; }
.brand b i { font-style: normal; font-weight: 300; }
.brand small { display: block; font-size: 7.5px; font-weight: 700; letter-spacing: .24em; opacity: .65; margin-top: 2px; }
.badge { display: inline-block; background: rgba(255,255,255,.16); border: 1px solid rgba(255,255,255,.35); border-radius: 999px; padding: 3px 15px; font-weight: 700; font-size: 12px; }
.wrap { padding: 14px 24px 4px; }
.kpis { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.kpi { border: 1px solid #e0e4ee; border-inline-start: 5px solid var(--c); border-radius: 10px; padding: 8px 13px; background: #fff; break-inside: avoid; }
.kpi .t { font-size: 11px; color: #667085; font-weight: 700; }
.kpi .v { font-size: 20px; font-weight: 800; color: var(--c); line-height: 1.3; margin-top: 1px; }
.kpi .h { font-size: 9.8px; color: #8a93a6; line-height: 1.45; margin-top: 2px; }
.note { margin-top: 10px; background: #fff8e6; border: 1px solid #f3dca0; border-radius: 10px; padding: 9px 14px; font-size: 10.8px; color: #6b4e00; break-inside: avoid; }
.note b { color: #8a5d00; }
.sec { padding-top: 15px; break-inside: avoid; }   /* padding (not margin): a margin is dropped when the section lands at the top of a new page */
.sec h2 { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 800; margin-bottom: 6px; }
.sec h2::before { content: ''; width: 5px; height: 18px; border-radius: 3px; background: var(--c, #2f55d4); }
.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
table { width: 100%; border-collapse: collapse; border: 1px solid #e0e4ee; border-radius: 8px; overflow: hidden; }
th { background: #1c2541; color: #fff; font-size: 11px; font-weight: 700; padding: 6px 10px; text-align: start; }
td { padding: 5px 10px; border-top: 1px solid #eef0f6; font-size: 11.5px; }
tbody tr:nth-child(even) td { background: #f6f8fe; }
td.n, th.n { text-align: end; white-space: nowrap; }
.pos { color: #168a52; font-weight: 800; } .warn { color: #c97d00; font-weight: 800; } .neg { color: #d6403a; font-weight: 800; } .strong { font-weight: 800; }
.empty { border: 1px dashed #cfd5e4; border-radius: 8px; padding: 11px; text-align: center; color: #8a93a6; font-size: 11.5px; }
.legend { display: flex; gap: 16px; font-size: 10.2px; color: #667085; margin-top: 5px; }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-inline-end: 5px; vertical-align: -1px; }
.chartbox { border: 1px solid #e0e4ee; border-radius: 10px; padding: 8px 10px 6px; }
.foot { margin: 12px 24px 0; padding-top: 8px; border-top: 1px solid #e0e4ee; display: flex; justify-content: space-between; font-size: 10px; color: #8a93a6; }
.foot .fx { direction: ltr; unicode-bidi: isolate; font-weight: 800; color: #2f55d4; }
`;

function kpi(title: string, value: string, hint: string, color: string): string {
  return `<div class="kpi" style="--c:${color}"><div class="t">${esc(title)}</div><div class="v">${esc(value)}</div><div class="h">${esc(hint)}</div></div>`;
}

function section(title: string, color: string, body: string): string {
  return `<div class="sec" style="--c:${color}"><h2>${esc(title)}</h2>${body}</div>`;
}

function table(heads: Array<{ t: string; n?: boolean }>, rows: string[][], empty: string): string {
  if (rows.length === 0) return `<div class="empty">${esc(empty)}</div>`;
  const head = heads.map((h) => `<th${h.n ? ' class="n"' : ''}>${esc(h.t)}</th>`).join('');
  const body = rows.map((r) => `<tr>${r.map((c, i) => `<td${heads[i]?.n ? ' class="n"' : ''}>${c}</td>`).join('')}</tr>`).join('');
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

/** Collected (light) and profit (green) bars, the first day on the right (the page is right-to-left). */
export function dailyChartSvg(daily: ReportSummary['daily']): string {
  const n = daily.length;
  if (n === 0) return '';
  const W = 700, H = 125, top = 8, bottom = 20, plot = H - top - bottom;
  const max = Math.max(1, ...daily.map((d) => Math.max(d.collected, d.profit)));
  const slot = W / n, bw = Math.min(13, slot * 0.38), every = n > 45 ? 7 : n > 20 ? 2 : 1;
  const f = (x: number): string => x.toFixed(1);
  const grid = [0, 0.25, 0.5, 0.75, 1].map((g) => `<line x1="0" x2="${W}" y1="${f(top + plot * (1 - g))}" y2="${f(top + plot * (1 - g))}" stroke="${g === 0 ? '#c9d0e0' : '#eef0f6'}" stroke-width="1"/>`).join('');
  const bars = daily.map((d, i) => {
    const cx = W - slot * (i + 0.5);
    const hc = (Math.max(d.collected, 0) / max) * plot, hp = (Math.max(d.profit, 0) / max) * plot;
    const label = i % every === 0 ? `<text x="${f(cx)}" y="${H - 6}" text-anchor="middle" font-size="9" fill="#667085">${esc(d.day.slice(8))}</text>` : '';
    return `<rect x="${f(cx - bw - 0.5)}" y="${f(top + plot - hc)}" width="${f(bw)}" height="${f(hc)}" rx="2" fill="#9db4f0"/>`
      + `<rect x="${f(cx + 0.5)}" y="${f(top + plot - hp)}" width="${f(bw)}" height="${f(hp)}" rx="2" fill="#168a52"/>${label}`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img">${grid}${bars}</svg>`;
}

/** The whole report as one HTML document (see the file comment). `now` is only used for the "created on" line. */
export function buildReportHtml(s: ReportSummary, shop: ReportShop, now: Date = new Date()): string {
  const r = s.repairs, tp = s.treasury.profit, tc = s.treasury.capital;
  const shopName = shop.name.trim() || 'المحل';
  const made = now.toLocaleString('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const contact = [shop.phone.trim(), shop.address.trim()].filter(Boolean).map(esc).join(' · ');

  const kpis = [
    kpi('عمليات مستلمة', String(r.received), 'اتفتحت في الفترة دي', '#2f55d4'),
    kpi('عمليات مسلّمة', String(r.delivered), 'اتسلّمت للعملاء في الفترة دي', '#168a52'),
    kpi('قيمة الفواتير', formatEgp(r.sales), 'إجمالي فواتير العمليات المستلمة في الفترة', '#1c2541'),
    kpi('اتحصّل فعلاً', formatEgp(r.collected), 'كل الفلوس اللي دخلت في الفترة، حتى من عمليات قديمة', '#0f8b8d'),
    kpi('الربح المتوقع من الفواتير', formatEgp(r.operationProfit), 'الفاتورة ناقص تكلفة القطع، حتى لو لسه ما اتحصّلتش', '#7a4fd1'),
    kpi('الربح اللي دخل الأرباح', formatEgp(tp.earned), 'اللي زاد عن تكلفة القطع من الفلوس المحصّلة فعلاً', '#168a52'),
  ].join('');

  const note = `<div class="note"><b>إزاي أقرا الأرقام؟</b> «الربح المتوقع» بيتحسب على الفاتورة كلها أول ما العملية تتفتح. «الربح اللي دخل الأرباح» بيدخل بس لما العميل يدفع: أول فلوس بتدفع بترجّع تمن القطعة، وبعدها كل جنيه ربح. فلو في فواتير لسه ما اتحصّلتش، أو اتحصّلت فلوس من عمليات قديمة، الرقمين هيبقوا مختلفين، وده طبيعي.</div>`;

  const money = (rows: Array<[string, string, string?]>): string =>
    table([{ t: 'البند' }, { t: 'المبلغ', n: true }], rows.map(([a, b, cls]) => [esc(a), `<span class="${cls ?? 'strong'}">${esc(b)}</span>`]), '');

  const topTable = table(
    [{ t: 'القطعة' }, { t: 'الكمية', n: true }, { t: 'المبيعات', n: true }, { t: 'الربح', n: true }],
    s.topItems.map((i) => [esc(itemLabel(i.name, i.brand)), esc(i.quantity), esc(formatEgp(i.revenue)), `<span class="pos">${esc(formatEgp(i.profit))}</span>`]),
    'لم تُستخدم قطع في هذه الفترة',
  );
  const debtors = table([{ t: 'العميل' }, { t: 'المتبقي', n: true }], s.debtors.map((c) => [esc(c.name), `<span class="warn">${esc(formatEgp(c.outstanding))}</span>`]), 'لا توجد مبالغ متبقية');
  const suppliers = table([{ t: 'المورد' }, { t: 'المتبقي', n: true }], s.supplierDebts.map((x) => [esc(x.name), `<span class="warn">${esc(formatEgp(x.outstanding))}</span>`]), 'لا توجد مستحقات');
  const lowRows = s.lowStock.slice(0, 16).map((a) => [esc(itemLabel(a.name, a.brand)), a.stockStatus === 'out' ? '<span class="neg">نافد</span>' : `<span class="warn">باقي ${esc(a.quantity)}</span>`]);
  const lowHeads = [{ t: 'القطعة' }, { t: 'الحالة', n: true }];
  const half = Math.ceil(lowRows.length / 2);
  const low = lowRows.length === 0
    ? table(lowHeads, [], 'لا توجد نواقص')
    : `<div class="cols">${table(lowHeads, lowRows.slice(0, half), '')}${lowRows.length > half ? table(lowHeads, lowRows.slice(half), '') : '<div></div>'}</div>`;
  const lowMore = s.lowStock.length > 16 ? `<div class="legend">+ ${esc(s.lowStock.length - 16)} صنف آخر، والقائمة الكاملة في تقرير النواقص</div>` : '';

  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<title>${esc(reportFileName(s))}</title><style>${CSS}</style></head><body>
<div class="hero"><div class="top"><div><h1>تقرير الأداء</h1><div class="shop">${esc(shopName)}</div>${contact ? `<div class="meta">${contact}</div>` : ''}</div>
<div class="side">${brandHtml()}<div class="badge">${esc(periodText(s))}</div><div class="meta">تاريخ الإصدار: ${esc(made)}</div></div></div></div>
<div class="wrap">
<div class="kpis">${kpis}</div>${note}
${section('يوم بيوم', '#2f55d4', s.daily.length === 0 ? '<div class="empty">لا توجد أيام</div>' : `<div class="chartbox">${dailyChartSvg(s.daily)}<div class="legend"><span><i style="background:#9db4f0"></i>المحصَّل</span><span><i style="background:#168a52"></i>الربح</span></div></div>`)}
<div class="cols">
${section('حركة الدرج', '#0f8b8d', money([['إيداعات', formatEgp(tc.deposits), 'pos'], ['سحوبات', formatEgp(tc.withdrawals)], ['مشتريات ودفعات موردين', formatEgp(tc.stockSpend)]]))}
${section('حركة الأرباح', '#168a52', money([['أرباح محصَّلة', formatEgp(tp.earned), 'pos'], ['سحوبات أرباح', formatEgp(tp.withdrawn)], ['محوَّل للدرج', formatEgp(tp.transferred)]]))}
</div>
${section('أكثر القطع استخداماً في الصيانة', '#7a4fd1', topTable)}
<div class="cols">
${section('عملاء عليهم مبالغ', '#c97d00', debtors)}
${section('مستحقات الموردين', '#c97d00', suppliers)}
</div>
${section(`نواقص المخزون (${s.stock.outOfStock} نافد · ${s.stock.lowStock} منخفض)`, '#d6403a', low + lowMore)}
<div class="legend" style="margin-top:8px">العملاء والموردين والمخزون بحالتهم «دلوقتي» وقت إصدار التقرير، مش خاصين بالفترة.</div>
</div>
${footHtml(shopName)}
</body></html>`;
}
