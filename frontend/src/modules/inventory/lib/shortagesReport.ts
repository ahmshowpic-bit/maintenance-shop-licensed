import type { Category, InventoryItem } from '@shared/types/inventory';
import { itemLabel } from '@/lib/itemName';
import { formatEgp } from '@/lib/money';
import { CSS, esc, type ReportShop } from '@/modules/reports/lib/reportHtml';
import { cairoDay } from '@/modules/treasury/lib/range';

/**
 * The shortages report (out of stock + low stock), grouped by category (screens, flats, batteries …), as ONE self-contained HTML page for
 * the desktop app to print to PDF and send on WhatsApp — same pipeline as the monthly report. Pure functions, so they can be tested.
 */
export interface ShortageGroup { categoryId: number; name: string; items: InventoryItem[]; out: number; low: number }

const isOut = (i: InventoryItem): boolean => i.quantity <= 0;
/** How many pieces to buy to get back to the minimum (at least 1). */
export const shortBy = (i: InventoryItem): number => Math.max(1, i.minQuantity - i.quantity);

/** Groups by category in the same order as the categories list; out-of-stock first inside a group, then by name. Empty groups are dropped. */
export function groupShortages(items: InventoryItem[], categories: Category[]): ShortageGroup[] {
  const order = new Map(categories.map((c, i) => [c.id, i]));
  const map = new Map<number, ShortageGroup>();
  for (const it of items) {
    const g = map.get(it.categoryId) ?? { categoryId: it.categoryId, name: it.categoryName ?? categories.find((c) => c.id === it.categoryId)?.name ?? 'بدون تصنيف', items: [], out: 0, low: 0 };
    g.items.push(it);
    if (isOut(it)) g.out++; else g.low++;
    map.set(it.categoryId, g);
  }
  const groups = [...map.values()];
  for (const g of groups) g.items.sort((a, b) => Number(isOut(b)) - Number(isOut(a)) || itemLabel(a.name, a.brand).localeCompare(itemLabel(b.name, b.brand), 'ar'));
  return groups.sort((a, b) => (order.get(a.categoryId) ?? 999) - (order.get(b.categoryId) ?? 999) || a.name.localeCompare(b.name, 'ar'));
}

export const shortagesFileName = (now: Date = new Date()): string => `نواقص-المخزون-${cairoDay(now.getTime())}`;

export function shortagesWhatsAppText(groups: ShortageGroup[], shopName: string): string {
  const out = groups.reduce((n, g) => n + g.out, 0), low = groups.reduce((n, g) => n + g.low, 0);
  return [
    `📋 نواقص ${shopName.trim() || 'المحل'}`,
    `• نافد: ${out} · منخفض: ${low}`,
    ...groups.map((g) => `• ${g.name}: ${g.items.length}`),
    'التفاصيل الكاملة في ملف الـ PDF 📎',
  ].join('\n');
}

const EXTRA_CSS = `
.grp { margin-top: 12px; }
.grp h2 { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13.5px; font-weight: 800; margin-bottom: 5px; break-after: avoid; }
.grp h2 span.c { font-size: 10.5px; font-weight: 700; color: #667085; }
.grp h2::before { content: ''; width: 5px; height: 17px; border-radius: 3px; background: #d6403a; margin-inline-end: 2px; }
.grp h2 > .t { flex: 1; }
table { table-layout: fixed; }
th:first-child { width: 38%; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
`;

/** The whole shortages report as one HTML document. `now` is only used for the "created on" line. */
export function buildShortagesHtml(groups: ShortageGroup[], shop: ReportShop, now: Date = new Date()): string {
  const shopName = shop.name.trim() || 'المحل';
  const made = now.toLocaleString('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const contact = [shop.phone.trim(), shop.address.trim()].filter(Boolean).map(esc).join(' · ');
  const out = groups.reduce((n, g) => n + g.out, 0), low = groups.reduce((n, g) => n + g.low, 0);
  const cost = groups.reduce((n, g) => n + g.items.reduce((m, i) => m + shortBy(i) * i.purchasePrice, 0), 0);

  const kpi = (t: string, v: string, h: string, c: string): string => `<div class="kpi" style="--c:${c}"><div class="t">${esc(t)}</div><div class="v">${esc(v)}</div><div class="h">${esc(h)}</div></div>`;
  const kpis = [
    kpi('أصناف نافدة', String(out), 'الكمية صفر', '#d6403a'),
    kpi('أصناف منخفضة', String(low), 'أقل من أو تساوي الحد الأدنى', '#c97d00'),
    kpi('تكلفة تقريبية للتكملة', formatEgp(cost), 'بسعر الجملة، لحد الوصول للحد الأدنى', '#2f55d4'),
  ].join('');

  const heads = ['الصنف', 'الحالة', 'الكمية', 'الحد الأدنى', 'المطلوب', 'سعر الجملة'];
  const section = (g: ShortageGroup): string => {
    const rows = g.items.map((i) => {
      const status = isOut(i) ? '<span class="neg">نافد</span>' : '<span class="warn">منخفض</span>';
      return `<tr><td>${esc(itemLabel(i.name, i.brand))}</td><td>${status}</td><td class="n">${esc(i.quantity)}</td><td class="n">${esc(i.minQuantity)}</td><td class="n strong">${esc(shortBy(i))}</td><td class="n">${esc(formatEgp(i.purchasePrice))}</td></tr>`;
    }).join('');
    const th = heads.map((h, idx) => `<th${idx >= 2 ? ' class="n"' : ''}>${h}</th>`).join('');
    return `<div class="grp"><h2><span class="t">${esc(g.name)}</span><span class="c">${esc(g.out)} نافد · ${esc(g.low)} منخفض</span></h2><table><thead><tr>${th}</tr></thead><tbody>${rows}</tbody></table></div>`;
  };

  const body = groups.length === 0 ? '<div class="empty" style="margin-top:14px">المخزون كله فوق الحد الأدنى، مفيش نواقص 🎉</div>' : groups.map(section).join('');

  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<title>${esc(shortagesFileName(now))}</title><style>${CSS}${EXTRA_CSS}</style></head><body>
<div class="hero"><div class="top"><div><div class="shop">${esc(shopName)}</div><h1>تقرير النواقص</h1>${contact ? `<div class="meta">${contact}</div>` : ''}</div>
<div style="text-align:end"><div class="badge">${esc(out + low)} صنف ناقص</div><div class="meta">تاريخ الإصدار: ${esc(made)}</div></div></div></div>
<div class="wrap"><div class="kpis">${kpis}</div>${body}</div>
<div class="foot"><span>${esc(shopName)}</span><span>تم إنشاء التقرير تلقائياً من برنامج المتخصص</span></div>
</body></html>`;
}
