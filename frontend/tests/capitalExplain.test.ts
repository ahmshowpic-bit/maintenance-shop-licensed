import type { CapitalFacts } from '@shared/types/reports';
import { describe, expect, it } from 'vitest';
import { explainCapitalGap } from '../src/modules/treasury/lib/capitalExplain';

const none = { total: 0, rows: [], more: 0 };
const base: CapitalFacts = { drawer: 0, stock: 0, tools: 0, owner: none, opening: none, supplier: none, customers: none, stockAdjust: none, priceChange: none };
const detail = <T,>(rows: T[], value: (r: T) => number) => ({ total: rows.reduce((n, r) => n + value(r), 0), rows, more: 0 });
const dep = (amount: number, id = 1) => detail([{ id, kind: 'deposit' as const, amount, note: null, createdAt: '2026-11-24T10:00:00Z' }], (r) => r.amount);
const sumLines = (e: NonNullable<ReturnType<typeof explainCapitalGap>>) => e.lines.reduce((n, l) => n + l.amount, 0);

describe('explainCapitalGap', () => {
  it('says nothing until the capital is set', () => {
    expect(explainCapitalGap(base, null)).toBeNull();
  });

  it('names the device and the customer behind a deficit', () => {
    // capital 200 = 100 cash + 100 opening stock; DV-0126 took a 60 part and its customer returned only 10 of that cost
    const customers = detail([{ repairId: 7, deviceCode: 'DV-0126', deviceModel: 'A12', deviceType: 'موبايل', customerName: 'أحمد سيد', status: 'delivered' as const, isQuick: false, deleted: false, partsUsed: 60, collected: 10, net: -50, remaining: 45, receivedAt: '2026-11-20T10:00:00Z' }], (r) => r.net);
    const e = explainCapitalGap({ ...base, drawer: 110, stock: 40, owner: dep(100), opening: detail([{ itemId: 1, itemName: 'شاشة', quantity: 1, value: 100 }], (r) => r.value), customers }, 200)!;
    expect(e.gap).toBe(-50);
    expect(e.lines).toHaveLength(1);
    expect(e.lines[0]!.id).toBe('customers');
    expect(e.lines[0]!.items[0]!.title).toContain('DV-0126');
    expect(e.lines[0]!.items[0]!.title).toContain('أحمد سيد');
    expect(e.lines[0]!.items[0]!.repairId).toBe(7);
    expect(e.lines[0]!.items[0]!.detail).toContain('باقي على العميل');
  });

  it('names the supplier invoice behind a surplus made of goods taken on credit', () => {
    const supplier = detail([{ purchaseId: 3, supplierId: 1, supplierName: 'مورد الشاشات', itemName: 'شاشة A12', quantity: 2, total: 80, paid: 30, remaining: 50, purchasedAt: '2026-11-20T10:00:00Z' }], (r) => r.remaining);
    const e = explainCapitalGap({ ...base, drawer: 100, stock: 50, owner: dep(100), supplier: { ...supplier, total: 50 } }, 100)!;
    expect(e.gap).toBe(50);
    expect(e.lines.map((l) => [l.id, l.amount])).toEqual([['supplier', 50]]);
    expect(e.lines[0]!.items[0]!.title).toContain('مورد الشاشات');
    expect(e.suggestedCapital).toBeNull();
  });

  it('money put in above the capital is a surplus and offers raising the capital to the recorded money', () => {
    const e = explainCapitalGap({ ...base, drawer: 130, owner: dep(130) }, 100)!;
    expect(e.gap).toBe(30);
    expect(e.lines.map((l) => [l.id, l.amount])).toEqual([['owner', 30]]);
    expect(e.lines[0]!.items[0]!.title).toContain('إيداع');
    expect(e.suggestedCapital).toBe(130);
  });

  it('a stock count that removed pieces is listed with its item', () => {
    const stockAdjust = detail([{ movementId: 9, itemId: 1, itemName: 'شاشة A12', quantity: -3, value: -120, note: 'جرد', createdAt: '2026-11-25T10:00:00Z' }], (r) => r.value);
    const e = explainCapitalGap({ ...base, drawer: 100, stock: 80, owner: dep(100), opening: detail([{ itemId: 1, itemName: 'شاشة A12', quantity: 5, value: 200 }], (r) => r.value), stockAdjust }, 300)!;
    expect(e.gap).toBe(-120);
    expect(e.lines.map((l) => [l.id, l.amount])).toEqual([['stockAdjust', -120]]);
    expect(e.lines[0]!.items[0]!.title).toContain('شاشة A12');
  });

  it('what no operation ties to is shown as «other» and the lines always add up to the gap', () => {
    const e = explainCapitalGap({ ...base, drawer: 80, stock: 70, owner: dep(100) }, 120)!;
    expect(sumLines(e)).toBe(e.gap);
    expect(e.lines.some((l) => l.id === 'other')).toBe(true);
  });
});
