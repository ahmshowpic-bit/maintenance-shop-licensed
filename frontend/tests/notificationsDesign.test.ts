import { readFileSync } from 'node:fs';
import type { RepairListRow } from '@shared/types/repairs';
import { describe, expect, it } from 'vitest';
import { buildAlerts } from '@/modules/notifications/lib/alerts';

const panel = readFileSync(new URL('../src/modules/notifications/components/SmartAlertsPanel.tsx', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../src/layouts/AppLayout.tsx', import.meta.url), 'utf8');

const DAY = 86_400_000;
const row = (id: number, daysAgo: number, remaining = 0) =>
  ({ id, receivedAt: new Date(Date.now() - daysAgo * DAY).toISOString(), remaining }) as unknown as RepairListRow;

describe('approved alert wording (dynamic counts, amounts, ages; English numerals)', () => {
  const alerts = buildAlerts({
    inRepair: [row(1, 46), row(2, 10), row(3, 4)],
    ready: [row(4, 2, 70_000), row(5, 1, 50_000)],
    readyAllLoaded: true,
    debtors: { count: 3, total: 140_000 },
    stock: { out: 19, low: 63 },
    suppliers: { count: 1, total: 350_300 },
  });
  const byId = Object.fromEntries(alerts.map((a) => [a.id, a]));

  it('uses the formal concise titles and details', () => {
    expect(byId.stuck).toMatchObject({ title: '3 أجهزة تجاوزت موعد التسليم', detail: 'الأقدم منذ 46 يومًا' });
    expect(byId.ready).toMatchObject({ title: 'جهازان جاهزان للاستلام', detail: 'المبلغ المستحق 1,200 ج.م' });
    expect(byId.stock).toMatchObject({ title: '19 صنفًا غير متوفر', detail: 'و63 صنفًا قاربت على النفاد' });
    expect(byId.suppliers).toMatchObject({ title: 'مبلغ مستحق لمورد', detail: 'الإجمالي 3,503 ج.م' });
    expect(byId.debtors).toMatchObject({ title: 'مبالغ مستحقة على 3 عملاء', detail: 'الإجمالي 1,400 ج.م' });
  });

  it('keeps singular and dual forms correct', () => {
    const one = buildAlerts({ inRepair: [row(1, 5)], ready: [row(2, 0)], readyAllLoaded: true, debtors: { count: 1, total: 100 }, stock: { out: 1, low: 0 }, suppliers: { count: 2, total: 200 } });
    const m = Object.fromEntries(one.map((a) => [a.id, a.title]));
    expect(m).toMatchObject({
      stuck: 'جهاز واحد تجاوز موعد التسليم', ready: 'جهاز واحد جاهز للاستلام',
      stock: 'صنف واحد غير متوفر', suppliers: 'مبالغ مستحقة لموردين', debtors: 'مبلغ مستحق على عميل واحد',
    });
  });
});

describe('dark identity alerts design', () => {
  it('full view: near-black, orange eyebrow, title, close circle, hairline rows, 44px tinted tiles, chevron', () => {
    for (const shown of ['bg-[#101418]', 'FIX MANAGER', 'text-[#f59e0b]', 'tracking-[2px]', 'التنبيهات',
      'إغلاق التنبيهات', 'rounded-full border border-[#2b3540]', 'border-b border-[#20272f]',
      'size-11', 'rounded-[13px]', 'ChevronLeft', 'text-[17px] font-extrabold', 'text-[#9aa7b4]', 'AlertRow']) {
      expect(panel).toContain(shown);
    }
    expect(layout).toContain('bg-[#101418]');
    expect(layout).toContain('onClose={() => setAlertsOpen(false)}');
  });
  it('no white surrounding banner in the full view', () => {
    expect(layout).not.toContain('bg-sidebar text-white"><button type="button" aria-label="إغلاق التنبيهات"');
    expect(panel).not.toContain('bg-white ');
  });
});
