import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const card = readFileSync(new URL('../src/modules/inventory/components/ItemsTable.tsx', import.meta.url), 'utf8');

describe('compact expandable inventory card', () => {
  it('shows every compatibility wrapped, with nothing folded, truncated or clipped', () => {
    expect(card).toContain('data-compatible-models');
    expect(card).toContain('flex min-w-0 flex-wrap');
    expect(card).toContain('names.map');
    for (const gone of ['MODELS_SHOWN', 'names.slice', 'عرض المزيد', 'truncate', 'line-clamp', 'overflow-hidden', 'min-w-[900px]']) {
      expect(card).not.toContain(gone);
    }
  });
  it('fits more items on screen and keeps name, status, quantity, type, prices and actions clear', () => {
    for (const shown of ['data-compact-inventory', 'data-item-card', 'lg:grid-cols-2', '2xl:grid-cols-3', 'STOCK_LABEL[st]', 'it.quantity', 'it.categoryName', 'جملة', 'بيع', 'actions.onBuy(it)', 'actions.onEdit(it)']) {
      expect(card).toContain(shown);
    }
    expect(card).toContain('[overflow-wrap:anywhere]');
  });
});
