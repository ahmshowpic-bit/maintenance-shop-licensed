import type { RepairListRow } from '@shared/types/repairs';
import { describe, expect, it } from 'vitest';
import { buildAlerts, gotWorse } from '@/modules/notifications/lib/alerts';

const DAY = 86_400_000;
const row = (id: number, daysAgo: number, remaining = 0) =>
  ({ id, receivedAt: new Date(Date.now() - daysAgo * DAY).toISOString(), remaining }) as unknown as RepairListRow;
const none = { count: 0, total: 0 };

describe('buildAlerts', () => {
  it('stays empty when nothing needs attention', () => {
    expect(buildAlerts({ inRepair: [row(1, 0), row(2, 2)], ready: [], readyAllLoaded: true, debtors: none })).toEqual([]);
  });

  it('flags piled-up repairs: amber from 3 days, red from 7', () => {
    expect(buildAlerts({ inRepair: [row(1, 4)], ready: [], readyAllLoaded: true, debtors: none })[0]).toMatchObject({ id: 'stuck', tone: 'warning', count: 1 });
    expect(buildAlerts({ inRepair: [row(1, 4), row(2, 9)], ready: [], readyAllLoaded: true, debtors: none })[0]).toMatchObject({ id: 'stuck', tone: 'danger', count: 2 });
  });

  it('shows ready devices (green when fresh) with the amount owed, and debtors; most urgent first', () => {
    const a = buildAlerts({ inRepair: [row(1, 8)], ready: [row(2, 1, 5000), row(3, 0, 2500)], readyAllLoaded: true, debtors: { count: 3, total: 10000 } });
    expect(a.map((x) => x.id)).toEqual(['stuck', 'debtors', 'ready']);
    expect(a.find((x) => x.id === 'ready')).toMatchObject({ tone: 'success', count: 2 });
    expect(a.find((x) => x.id === 'ready')?.detail).toContain('المبلغ المستحق');
  });
});

describe('card text', () => {
  const named = (id: number, daysAgo: number, model: string) => ({ ...row(id, daysAgo), deviceType: 'موبايل', deviceModel: model }) as unknown as RepairListRow;
  it('gives a short label (no number) and names the oldest device', () => {
    const [a] = buildAlerts({ inRepair: [named(1, 4, 'OPPO A54'), named(2, 26, 'REALME C3')], ready: [], readyAllLoaded: true, debtors: none });
    expect(a).toMatchObject({ label: 'تجاوزت موعد التسليم', count: 2 });
    expect(a?.detail).toContain('REALME C3');
    expect(a?.detail).toContain('منذ 26 يومًا');
    expect(a?.detail).not.toContain('OPPO A54');
  });
  it('uses the singular label for one item', () => {
    expect(buildAlerts({ inRepair: [], ready: [], readyAllLoaded: true, debtors: { count: 1, total: 100 } })[0]?.label).toBe('مبلغ مستحق على عميل');
  });
});

describe('stock and suppliers cards', () => {
  it('leaves them out when the numbers are unknown or zero', () => {
    expect(buildAlerts({ inRepair: [], ready: [], readyAllLoaded: true, debtors: none, stock: { out: 0, low: 0 }, suppliers: { count: 0, total: 0 } })).toEqual([]);
    expect(buildAlerts({ inRepair: [], ready: [], readyAllLoaded: true, debtors: none })).toEqual([]);
  });
  it('out of stock leads to the out filter and mentions the low ones; only low leads to the low filter', () => {
    const [a] = buildAlerts({ inRepair: [], ready: [], readyAllLoaded: true, debtors: none, stock: { out: 7, low: 2 } });
    expect(a).toMatchObject({ id: 'stock', count: 7, label: 'أصناف غير متوفرة', to: '/inventory?status=out' });
    expect(a?.detail).toBe('وصنفان قاربا على النفاد');
    const [b] = buildAlerts({ inRepair: [], ready: [], readyAllLoaded: true, debtors: none, stock: { out: 0, low: 3 } });
    expect(b).toMatchObject({ id: 'stock', count: 3, to: '/inventory?status=low' });
  });
  it('shows suppliers we owe, opening the owing filter', () => {
    const [a] = buildAlerts({ inRepair: [], ready: [], readyAllLoaded: true, debtors: none, suppliers: { count: 1, total: 364300 } });
    expect(a).toMatchObject({ id: 'suppliers', count: 1, label: 'مبلغ مستحق لمورد', to: '/suppliers?owing=1' });
  });
});

describe('gotWorse', () => {
  const cards = buildAlerts({ inRepair: [row(1, 4)], ready: [], readyAllLoaded: true, debtors: none });
  it('is quiet when nothing changed or things improved', () => {
    expect(gotWorse(new Map([['stuck', { count: 1, rank: 2 }]]), cards)).toBeNull();
    expect(gotWorse(new Map([['stuck', { count: 5, rank: 3 }]]), cards)).toBeNull();
  });
  it('fires on a new card, a higher count or a redder tone', () => {
    expect(gotWorse(new Map(), cards)?.id).toBe('stuck');
    expect(gotWorse(new Map([['stuck', { count: 0, rank: 2 }]]), cards)?.id).toBe('stuck');
    expect(gotWorse(new Map([['stuck', { count: 1, rank: 1 }]]), cards)?.id).toBe('stuck');
  });
});
