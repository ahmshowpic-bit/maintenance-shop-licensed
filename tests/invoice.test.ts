import { describe, expect, it } from 'vitest';
import {
  addLine, emptyLine, pickInto, hasErrors, invoiceTotal, lineFromItem, newItemLine, previousItems, priceWithMargin, restockQuantity, toInvoiceBody, validateInvoice,
} from '../src/modules/suppliers/lib/invoiceForm';

const item = (id: number, cost = 5000) => ({ id, name: `صنف ${id}`, purchasePrice: cost });

describe('supplier invoice lines', () => {
  it('reuses the first empty row and merges the same inventory item into one line', () => {
    let r = addLine([emptyLine(1)], lineFromItem(2, item(7)));
    expect(r.lines).toHaveLength(1); expect(r.lines[0]).toMatchObject({ key: 1, itemId: 7, unitCost: 5000 }); expect(r.key).toBe(1);
    r = addLine(r.lines, lineFromItem(3, item(8)));
    expect(r.lines).toHaveLength(2); expect(r.key).toBe(3);
    r = addLine(r.lines, lineFromItem(4, item(7), 4));
    expect(r.lines).toHaveLength(2); expect(r.lines[0]!.quantity).toBe('5'); expect(r.key).toBe(1);
  });
  it('picking inside a row fills that row, or merges into the row that already has the item', () => {
    const rows = [{ ...lineFromItem(1, item(7)), quantity: '2' }, emptyLine(2), emptyLine(3)];
    const filled = pickInto(rows, 3, lineFromItem(9, item(5)));
    expect(filled.lines.map((l) => l.itemId)).toEqual([7, null, 5]); expect(filled.key).toBe(3);
    const merged = pickInto(rows, 2, lineFromItem(9, item(7), 3));
    expect(merged.lines.map((l) => [l.key, l.quantity])).toEqual([[1, '5'], [3, '1']]); expect(merged.key).toBe(1);
  });
  it('totals the invoice and ignores empty rows', () => {
    const lines = [{ ...lineFromItem(1, item(1, 1000)), quantity: '3' }, emptyLine(2), { ...newItemLine(3, 'شاشة', 4), quantity: '2', unitCost: 500 }];
    expect(invoiceTotal(lines)).toBe(4000);
  });
  it('validates: at least one line, quantity, cost; a new item also needs category and sell price; paid ≤ total', () => {
    expect(validateInvoice([emptyLine(1)], null).general).toBeTruthy();
    const bad = [{ ...newItemLine(1, 'x', null), quantity: '0' }];
    expect(Object.keys(validateInvoice(bad, null).lines[1]!).sort()).toEqual(['categoryId', 'quantity', 'sellPrice', 'unitCost']);
    const good = [{ ...lineFromItem(1, item(1, 1000)), quantity: '2' }];
    expect(hasErrors(validateInvoice(good, 2000))).toBe(false);
    expect(validateInvoice(good, 2001).paidNow).toBeTruthy();
  });
  it('builds the request: existing item → itemId, new item → newItem; empty rows dropped; paidNow defaults to 0', () => {
    const lines = [
      { ...lineFromItem(1, item(9, 1000)), quantity: '2' }, emptyLine(2),
      { ...newItemLine(3, ' شاشة Honor ', 5), brand: ' Honor ', unitCost: 5000, sellPrice: 9000 },
    ];
    expect(toInvoiceBody(lines, null, ' ')).toEqual({
      lines: [{ itemId: 9, quantity: 2, unitCost: 1000 }, { newItem: { name: 'شاشة Honor', categoryId: 5, brand: 'Honor', sellPrice: 9000 }, quantity: 1, unitCost: 5000 }],
      paidNow: 0, note: null,
    });
  });
  it('suggests restock quantity, sell price with margin, and previous items', () => {
    expect(restockQuantity({ quantity: 0, minQuantity: 2 })).toBe(4);
    expect(restockQuantity({ quantity: 3, minQuantity: 1 })).toBe(1);
    expect(priceWithMargin(12000, 30)).toBe(15600);
    expect(priceWithMargin(11111, 20)).toBe(13300);
    const prev = previousItems([
      { itemId: 1, itemName: 'أ', unitCost: 100, purchasedAt: '2026-01-01T00:00:00Z' },
      { itemId: 1, itemName: 'أ', unitCost: 120, purchasedAt: '2026-03-01T00:00:00Z' },
      { itemId: null, itemName: 'حر', unitCost: 5, purchasedAt: '2026-04-01T00:00:00Z' },
      { itemId: 2, itemName: 'ب', unitCost: 50, purchasedAt: '2026-02-01T00:00:00Z' },
    ]);
    expect(prev.map((p) => [p.itemId, p.purchasePrice])).toEqual([[1, 120], [2, 50]]);
  });
});
