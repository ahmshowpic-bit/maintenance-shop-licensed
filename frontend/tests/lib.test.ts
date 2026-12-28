import { describe, expect, it } from 'vitest';
import type { ItemSearchResult } from '@shared/types/inventory';
import { addPart, addPartToForm, computeTotals, deviceTypeOf, emptyForm, modelFromPart, toPayload, validateForm } from '../src/modules/devices/lib/repairForm';
import { formatEgp, parseEgpInput, piastresToInput } from '../src/lib/money';

const item = (o: Partial<ItemSearchResult> = {}): ItemSearchResult => ({
  id: 1, name: 'Samsung A12 شاشة', categoryId: 1, categoryName: 'شاشة', brand: 'Samsung', kind: 'part', internalCode: null,
  quantity: 4, minQuantity: 1, sellPrice: 25000, purchasePrice: 12000, screenType: null, hasFrame: null, stockStatus: 'ok', ...o,
});

describe('money', () => {
  it('parses what the owner types into integer piastres', () => {
    expect(parseEgpInput('250')).toBe(25000);
    expect(parseEgpInput('250.5')).toBe(25050);
    expect(parseEgpInput('250,75')).toBe(25075);
    expect(parseEgpInput('٢٥٠')).toBe(25000);          // Arabic-Indic digits
    expect(parseEgpInput('٢٥٠٫٥')).toBe(25050);        // Arabic decimal mark
    expect(parseEgpInput('0.1')).toBe(10);
    expect(parseEgpInput('19.99')).toBe(1999);         // would be 1998.9999… with floats
    expect(parseEgpInput('')).toBeNull();
    expect(parseEgpInput('  ')).toBeNull();
  });
  it('rejects anything that is not an amount', () => {
    for (const bad of ['abc', '1.234', '-5', '1e3', '12.', '1.2.3', '99999999999']) expect(parseEgpInput(bad), bad).toBe('invalid');
  });
  it('formats and round-trips', () => {
    expect(formatEgp(123000)).toBe('1,230 ج.م');
    expect(formatEgp(25050)).toBe('250.50 ج.م');
    expect(formatEgp(0)).toBe('0 ج.م');
    expect(formatEgp(-5000)).toBe('-50 ج.م');
    for (const p of [0, 1, 99, 100, 25050, 123456789]) expect(parseEgpInput(piastresToInput(p))).toBe(p);
  });
});

describe('repair form', () => {
  it('computes totals like the API (parts + labor − discount)', () => {
    const f = { ...emptyForm(), parts: addPart([], item()), laborCost: 5000, discount: 1000, paidNow: 4000 };
    expect(computeTotals(f)).toEqual({ partsTotal: 25000, laborCost: 5000, discount: 1000, total: 29000, paidNow: 4000, remaining: 25000 });
  });
  it('a price override replaces the default sell price', () => {
    const parts = addPart([], item()).map((p) => ({ ...p, unitPrice: 11000, quantity: 2 }));
    expect(computeTotals({ ...emptyForm(), parts }).partsTotal).toBe(22000);
  });
  it('adding the same part twice bumps the quantity instead of duplicating the row', () => {
    const parts = addPart(addPart([], item()), item({ quantity: 3 }));
    expect(parts).toHaveLength(1);
    expect(parts[0]!.quantity).toBe(2);
    expect(parts[0]!.available).toBe(3);
  });
  it('validates the same rules the server enforces', () => {
    expect(validateForm(emptyForm())).toHaveProperty('customerName');
    const base = { ...emptyForm(), customerName: 'أحمد', parts: addPart([], item({ quantity: 1 })) };
    expect(validateForm(base)).toEqual({});
    expect(validateForm({ ...base, parts: base.parts.map((p) => ({ ...p, quantity: 2 })) })).toHaveProperty(`part-${base.parts[0]!.key}`);
    expect(validateForm({ ...base, discount: 99999999 })).toHaveProperty('discount');
    expect(validateForm({ ...base, paidNow: 99999999 })).toHaveProperty('paidNow');
  });
  it('builds the API payload: trims, drops empty phone, only sends unitPrice when overridden', () => {
    const parts = addPart(addPart([], item()), item({ id: 2, name: 'بطارية', sellPrice: 12000 })).map((p) => (p.itemId === 2 ? { ...p, unitPrice: 11000 } : p));
    const payload = toPayload({ ...emptyForm(), customerName: '  أحمد  ', customerPhone: ' ', deviceModel: ' ', parts, laborCost: 3000 });
    expect(payload.customer).toEqual({ name: 'أحمد' });
    expect(payload.deviceModel).toBeNull();
    expect(payload.parts).toEqual([{ itemId: 1, quantity: 1 }, { itemId: 2, quantity: 1, unitPrice: 11000 }]);
    expect(payload).toMatchObject({ laborCost: 3000, discount: 0, paidNow: 0, status: 'in_repair', notes: null });
  });
  it('a new repair is always «قيد الإصلاح» and its kind follows the first part (plain «موبايل» without parts)', () => {
    const base = { ...emptyForm(), customerName: 'أحمد' };
    expect(toPayload({ ...base, status: 'delivered' }).status).toBe('in_repair');
    expect(toPayload(base).deviceType).toBe('موبايل');
    expect(toPayload({ ...base, parts: addPart([], item({ categoryName: 'بطارية' })) }).deviceType).toBe('بطارية');
    expect(deviceTypeOf([])).toBe('موبايل');
  });
  it('choosing a part fills the device model (the part name without its category) unless the owner typed one', () => {
    expect(modelFromPart({ name: 'Honor X6A شاشة', categoryName: 'شاشة' })).toBe('Honor X6A');         // category last: the usual way
    expect(modelFromPart({ name: 'شاشة Honor X6A', categoryName: 'شاشة' })).toBe('Honor X6A');         // category first works too
    expect(modelFromPart({ name: 'Honor X6A', categoryName: 'شاشة' })).toBe('Honor X6A');
    expect(modelFromPart({ name: 'Apple  7 plus   شاشة', categoryName: 'شاشة' })).toBe('Apple 7 plus');
    expect(modelFromPart({ name: 'بطارية', categoryName: 'بطارية' })).toBe('');
    const picked = addPartToForm(emptyForm(), item({ name: 'Honor X6A شاشة', categoryName: 'شاشة', brand: null }));
    expect(picked.deviceModel).toBe('Honor X6A');
    expect(addPartToForm(picked, item({ id: 2, name: 'Honor X6A بطارية', categoryName: 'بطارية', brand: null })).deviceModel).toBe('Honor X6A');       // second part keeps it
    const typed = addPartToForm({ ...emptyForm(), deviceModel: 'A12', modelEdited: true }, item());
    expect(typed.deviceModel).toBe('A12');                                                                                        // never overwritten
    expect(typed.parts).toHaveLength(1);
  });
});

import { warningText } from '../src/modules/devices/hooks/useRepairs';
describe('server warnings', () => {
  it('are worded by the UI with its own money format', () => {
    expect(warningText({ code: 'DELIVERED_WITH_BALANCE', message: 'x ٣٦٠٫٠٠', amount: 36000 })).toBe('تم التسليم ويتبقى على العميل 360 ج.م');
    expect(warningText({ code: 'PROFIT_NEGATIVE', message: 'x', amount: -30000 })).toContain('-300 ج.م');
    expect(warningText({ code: 'CAPITAL_NEGATIVE', message: 'fallback' })).toBe('fallback');
  });
});

describe('modelFromPart with a company', () => {
  it('puts the company in front of the model, once', () => {
    expect(modelFromPart({ name: 'A15', categoryName: 'شاشة', brand: 'OPPO' })).toBe('OPPO A15');
    expect(modelFromPart({ name: 'Honor X6A شاشة', categoryName: 'شاشة', brand: 'Honor' })).toBe('Honor X6A');
    expect(modelFromPart({ name: 'A15', categoryName: 'شاشة', brand: null })).toBe('A15');
  });
});
