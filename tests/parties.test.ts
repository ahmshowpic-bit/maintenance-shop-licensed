import { describe, expect, it } from 'vitest';
import { emptyPurchaseForm, purchaseTotal, toPurchaseBody, validatePurchase } from '../src/modules/suppliers/lib/purchaseForm';

const base = () => ({ ...emptyPurchaseForm(), itemName: 'لاصق', quantity: '4', unitCost: 5000 });

describe('supplier purchase form', () => {
  it('computes the invoice total only when quantity and cost are valid', () => {
    expect(purchaseTotal(base())).toBe(20000);
    expect(purchaseTotal({ quantity: '0', unitCost: 5000 })).toBeNull();
    expect(purchaseTotal({ quantity: '2.5', unitCost: 5000 })).toBeNull();
    expect(purchaseTotal({ quantity: '3', unitCost: null })).toBeNull();
  });
  it('needs an item (inventory or free text), a quantity and a cost', () => {
    expect(Object.keys(validatePurchase(emptyPurchaseForm())).sort()).toEqual(['itemName', 'unitCost']);
    expect(validatePurchase(base())).toEqual({});
    expect(validatePurchase({ ...base(), itemName: '', itemId: 7 })).toEqual({});
  });
  it('refuses paying more than the invoice', () => {
    expect(validatePurchase({ ...base(), paidNow: 20001 }).paidNow).toBeTruthy();
    expect(validatePurchase({ ...base(), paidNow: 20000 })).toEqual({});
  });
  it('builds the body: inventory item sends itemId only, free text sends the name; paidNow defaults to 0', () => {
    expect(toPurchaseBody(base())).toEqual({ itemName: 'لاصق', quantity: 4, unitCost: 5000, paidNow: 0, note: null });
    expect(toPurchaseBody({ ...base(), itemId: 9, itemName: 'شاشة', paidNow: 1000, note: ' x ' })).toEqual({ itemId: 9, quantity: 4, unitCost: 5000, paidNow: 1000, note: 'x' });
  });
});
