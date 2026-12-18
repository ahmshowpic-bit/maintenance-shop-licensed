import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const pages = {
  inventory: '../src/modules/inventory/pages/InventoryPage.tsx',
  customers: '../src/modules/customers/pages/CustomersPage.tsx',
  suppliers: '../src/modules/suppliers/pages/SuppliersPage.tsx',
  repairs: '../src/modules/devices/pages/RepairsPage.tsx',
};

describe('search results directly under the search box', () => {
  it('searching starts with the first typed character, not after debounce', () => {
    for (const path of Object.values(pages)) {
      const page = read(path);
      expect(page).toContain('const searching = text.trim().length > 0;');
      expect(page).toContain('useDebounced(text, 150)');
    }
  });
  it('inventory hides action buttons, stats and filters while searching', () => {
    const page = read(pages.inventory);
    expect(page).toContain('{!searching && <StockSummary');
    expect(page).toContain('{!searching && <div className="flex');
    expect(page).toMatch(/\{!searching && (?:<div className="flex flex-wrap items-center gap-3 border-b|<><Select aria-label="تصفية بالتصنيف")/);
    // results table stays rendered (not gated by searching) and clearing restores the page
    expect(page).toContain('<ItemsTable');
    expect(page).not.toContain('{searching && <ItemsTable');
  });
  it('customers and suppliers hide stats while searching', () => {
    expect(read(pages.customers)).toContain('{!searching && <div className="grid grid-cols-1');
    expect(read(pages.suppliers)).toContain('{!searching && <div className="grid grid-cols-2');
  });
  it('repairs hides header actions and filters while searching', () => {
    const page = read(pages.repairs);
    expect(page).toContain('{!searching && <div className="flex flex-wrap items-center gap-2">');
    expect(page).toContain('{!searching && <><Select aria-label="تصفية بالحالة"');
    expect(page).toContain('<RepairsBoard');
  });
});
