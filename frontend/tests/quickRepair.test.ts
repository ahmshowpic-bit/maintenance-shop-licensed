import { describe, expect, it } from 'vitest';
import type { ItemSearchResult } from '@shared/types/inventory';
import { clearPart, emptyQuick, pickPart, quickPaymentSummary, quickTotals, setQuantity, toQuickPayload, validateQuick, type QuickFormState } from '../src/modules/devices/lib/quickForm';
import { KEYS, isSaveKey, matchesCombo, navCombo } from '../src/lib/hotkeys';

const screen: ItemSearchResult = {
  id: 7, name: 'شاشة SAM A14', categoryId: 1, categoryName: 'شاشة', brand: null, kind: 'part', internalCode: null, quantity: 3, minQuantity: 1,
  sellPrice: 25000, purchasePrice: 10000, screenType: null, hasFrame: null, stockStatus: 'ok',
};
const withScreen = (): QuickFormState => pickPart(emptyQuick(), screen);

describe('a screen means the work is «شاشة»', () => {
  it('fills the work when a screen is picked, takes it back, and never overwrites the owner', () => {
    const f = withScreen();
    expect(f.work).toBe('شاشة');
    expect(clearPart(f).work).toBe('');
    expect(pickPart({ ...emptyQuick(), work: 'تغيير سوكت', workEdited: true }, screen).work).toBe('تغيير سوكت');
    expect(pickPart(emptyQuick(), { ...screen, name: 'بطارية SAM A14', categoryName: 'بطارية' }).work).toBe('');
    expect(pickPart(emptyQuick(), { ...screen, categoryName: 'شاشه' }).work).toBe('شاشة');
    expect(toQuickPayload(f, null).work).toBe('شاشة');
  });
});

describe('quick repair form', () => {
  it('a part fills the device name and the price; hand-work needs nothing', () => {
    const f = withScreen();
    expect(f.deviceModel).toBe('SAM A14'); expect(f.price).toBe(25000);
    const t = quickTotals(f);
    expect([t.total, t.paid, t.remaining, t.profit]).toEqual([25000, 25000, 0, 15000]);
    expect(validateQuick(f)).toEqual({});
    const hand = { ...emptyQuick(), price: 12000 };
    expect([quickTotals(hand).labor, quickTotals(hand).profit]).toEqual([12000, 12000]);
    expect(validateQuick(hand)).toEqual({});
  });

  it('never overwrites what the owner typed', () => {
    const f = pickPart({ ...emptyQuick(), deviceModel: 'جلاكسي', modelEdited: true, price: 9000, priceEdited: true }, screen);
    expect(f.deviceModel).toBe('جلاكسي'); expect(f.price).toBe(9000);
    expect(clearPart(f).price).toBe(9000);
  });

  it('price below the part is a discount (profit stays the real one); above is labor', () => {
    const low = { ...withScreen(), price: 20000, priceEdited: true };
    const a = quickTotals(low);
    expect([a.autoDiscount, a.labor, a.total, a.profit]).toEqual([5000, 0, 20000, 10000]);
    const high = { ...withScreen(), price: 30000, priceEdited: true };
    const b = quickTotals(high);
    expect([b.autoDiscount, b.labor, b.total]).toEqual([0, 5000, 30000]);
    expect(quickTotals({ ...withScreen(), price: 8000, priceEdited: true }).profit).toBe(-2000);   // below cost → negative, shown red
  });

  it('extra discount lowers the total; the payment follows the total until typed', () => {
    const f = { ...withScreen(), discount: 3000 };
    expect([quickTotals(f).total, quickTotals(f).paid, quickTotals(f).remaining]).toEqual([22000, 22000, 0]);
    const partial = { ...f, paidEdited: true, paidNow: 10000 };
    expect(quickTotals(partial).remaining).toBe(12000);
  });

  it('quantity scales the price until the price is typed', () => {
    expect(setQuantity(withScreen(), 2).price).toBe(50000);
    expect(setQuantity({ ...withScreen(), price: 1, priceEdited: true }, 2).price).toBe(1);
    expect(validateQuick(setQuantity(withScreen(), 4)).quantity).toMatch(/3/);
  });

  it('a balance requires a real name and phone; paid in full does not', () => {
    const owing = { ...withScreen(), paidEdited: true, paidNow: 5000 };
    const e = validateQuick(owing);
    expect(e.customerName).toBeTruthy(); expect(e.customerPhone).toBeTruthy();
    expect(validateQuick({ ...owing, customerName: 'سمير', customerPhone: '٠١٠٩٩٩٩٨٨٨٨' })).toEqual({});
    expect(validateQuick({ ...owing, customerName: 'عميل طياري', customerPhone: '01099998888' }).customerName).toBeTruthy();
  });

  it('rejects empty price, discount over price, overpayment', () => {
    expect(validateQuick(emptyQuick()).price).toBeTruthy();
    expect(validateQuick({ ...withScreen(), discount: 30000 }).discount).toBeTruthy();
    expect(validateQuick({ ...withScreen(), paidEdited: true, paidNow: 26000 }).paidNow).toBeTruthy();
  });

  it('builds the payload the API expects', () => {
    const f = { ...withScreen(), customerName: ' سمير ', customerPhone: '٠١٠٩٩٩٩٨٨٨٨', work: ' تغيير شاشة ', discount: 1000 };
    expect(toQuickPayload(f, null)).toEqual({
      customer: { name: 'سمير', phone: '01099998888' }, itemId: 7, quantity: 1, deviceType: 'شاشة', deviceModel: 'SAM A14',
      work: 'تغيير شاشة', price: 25000, discount: 1000, paidNow: 24000,
    });
    expect(toQuickPayload(f, 12).customer).toEqual({ id: 12 });
    const bare = toQuickPayload({ ...emptyQuick(), price: 5000 }, null);
    expect(bare).toEqual({ deviceType: 'موبايل', deviceModel: null, work: null, price: 5000, discount: 0, paidNow: 5000 });
    expect('customer' in bare).toBe(false); expect('itemId' in bare).toBe(false);
  });
});

describe('shortcuts', () => {
  const ev = (code: string, o: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) =>
    ({ code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });
  it('match the physical key plus the exact modifiers', () => {
    expect(matchesCombo(ev('F2'), KEYS.quick)).toBe(true);
    expect(matchesCombo(ev('F2', { ctrlKey: true }), KEYS.quick)).toBe(false);
    expect(matchesCombo(ev('F4'), KEYS.newItem)).toBe(true);
    expect(matchesCombo(ev('F5'), KEYS.newCustomer)).toBe(true);
    expect(matchesCombo(ev('KeyF', { ctrlKey: true }), KEYS.search)).toBe(true);
    expect(matchesCombo(ev('KeyF'), KEYS.search)).toBe(false);
    expect(matchesCombo(ev('Slash'), KEYS.searchAlt)).toBe(true);
    expect(matchesCombo(ev('Slash', { shiftKey: true }), KEYS.searchAlt)).toBe(false);
    expect(matchesCombo(ev('Slash', { shiftKey: true }), KEYS.helpAlt)).toBe(true);
    expect(matchesCombo(ev('Digit3', { metaKey: true }), navCombo(3))).toBe(true);
    expect(matchesCombo(ev('KeyL', { ctrlKey: true, altKey: true }), KEYS.lock)).toBe(false);
  });
  it('Ctrl+Enter saves; plain Enter and other combos do not', () => {
    expect(isSaveKey(ev('Enter', { ctrlKey: true }))).toBe(true);
    expect(isSaveKey(ev('NumpadEnter', { ctrlKey: true }))).toBe(true);
    expect(isSaveKey(ev('Enter', { ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isSaveKey(ev('Enter'))).toBe(false);
    expect(isSaveKey(ev('KeyA', { ctrlKey: true }))).toBe(false);
  });
});

describe('payment banner labels paid and remaining separately', () => {
  it('fully paid 50 shows paid 50 and remaining 0, never a bare 0', () => {
    expect(quickPaymentSummary({ paid: 5000, remaining: 0 })).toEqual({
      status: 'مدفوع بالكامل', paidText: 'المدفوع 50 ج.م', remainingText: 'المتبقي 0 ج.م',
    });
  });
  it('partial and unpaid keep both amounts labelled', () => {
    expect(quickPaymentSummary({ paid: 2000, remaining: 3000 })).toEqual({
      status: 'المتبقي على العميل (آجل)', paidText: 'المدفوع 20 ج.م', remainingText: 'المتبقي 30 ج.م',
    });
    expect(quickPaymentSummary({ paid: 0, remaining: 5000 })).toEqual({
      status: 'المتبقي على العميل (آجل)', paidText: 'المدفوع 0 ج.م', remainingText: 'المتبقي 50 ج.م',
    });
  });
});
