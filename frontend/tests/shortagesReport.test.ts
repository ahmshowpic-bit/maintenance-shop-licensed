import { describe, expect, it } from 'vitest';
import type { Category, InventoryItem } from '../../shared/types/inventory';
import { buildShortagesHtml, groupShortages, shortBy, shortagesWhatsAppText } from '../src/modules/inventory/lib/shortagesReport';

const cat = (id: number, name: string): Category => ({ id, name, isScreen: false, sortOrder: id, isSystem: false, isActive: true, createdAt: '' });
const item = (id: number, name: string, categoryId: number, quantity: number, minQuantity = 2): InventoryItem => ({
  id, name, categoryId, brand: null, internalCode: null, quantity, minQuantity, purchasePrice: 10_000, sellPrice: 15_000, condition: 'new', origin: null,
  screenType: null, hasFrame: null, notes: null, usageCount: 0, createdAt: '', updatedAt: '',
} as InventoryItem);
const cats = [cat(1, 'شاشة'), cat(2, 'فلات')];

describe('shortages report', () => {
  const groups = groupShortages([item(1, 'B', 2, 1), item(2, 'A15 <x>', 1, 1), item(3, 'A11', 1, 0)], cats);
  it('groups by category in category order, out of stock first', () => {
    expect(groups.map((g) => g.name)).toEqual(['شاشة', 'فلات']);
    expect(groups[0]!.items.map((i) => i.id)).toEqual([3, 2]);
    expect(groups[0]).toMatchObject({ out: 1, low: 1 });
  });
  it('needed quantity is at least 1', () => { expect(shortBy(item(1, 'x', 1, 0, 3))).toBe(3); expect(shortBy(item(1, 'x', 1, 2, 2))).toBe(1); });
  it('html escapes data and is self-contained; empty state works', () => {
    const html = buildShortagesHtml(groups, { name: 'المتخصص', phone: '', address: '' });
    expect(html).toContain('&lt;x&gt;'); expect(html).not.toContain('<x>'); expect(html.toLowerCase()).not.toContain('<script'); expect(html).toContain('FixManager'); expect(html).not.toContain('برنامج المتخصص');
    expect(buildShortagesHtml([], { name: '', phone: '', address: '' })).toContain('لا توجد نواقص');
  });
  it('whatsapp text lists each category count', () => { expect(shortagesWhatsAppText(groups, 'المتخصص')).toContain('• شاشة: 2'); });
});
