import { describe, expect, it } from 'vitest';
import { addModel, emptyItemForm, parseCount, toCreatePayload, toUpdatePayload, validateItemForm } from '../src/modules/inventory/lib/itemForm';

const valid = () => ({ ...emptyItemForm(3), name: '  شاشة A12 ', purchasePrice: 10000, sellPrice: 25000 });

describe('inventory item form', () => {
  it('parses counts (Arabic digits ok, decimals/negatives rejected)', () => {
    expect(parseCount('12')).toBe(12);
    expect(parseCount('٣٤')).toBe(34);
    expect(parseCount('')).toBeNull();
    for (const bad of ['1.5', '-2', 'abc', '99999999']) expect(parseCount(bad), bad).toBe('invalid');
  });
  it('requires name, category and both prices', () => {
    const e = validateItemForm(emptyItemForm(), 'create');
    expect(Object.keys(e).sort()).toEqual(['categoryId', 'name', 'purchasePrice', 'sellPrice']);
    expect(validateItemForm(valid(), 'create')).toEqual({});
  });
  it('builds the create payload: trimmed, opening stock only when > 0, screen fields only for screen categories', () => {
    const f = { ...valid(), openingQuantity: '5', screenType: 'OLED', hasFrame: 'yes' as const, models: ['A12'] };
    const screen = toCreatePayload(f, true);
    expect(screen).toMatchObject({ name: 'شاشة A12', categoryId: 3, openingQuantity: 5, screenType: 'OLED', hasFrame: true, compatibleModels: ['A12'] });
    const plain = toCreatePayload(f, false);
    expect(plain.screenType).toBeNull(); expect(plain.hasFrame).toBeNull();
    expect('openingQuantity' in toCreatePayload(valid(), false)).toBe(false);
  });
  it('never sends a quantity when editing', () => {
    expect('openingQuantity' in toUpdatePayload({ ...valid(), openingQuantity: '9' }, false)).toBe(false);
  });
  it('adds compatible models without duplicates', () => {
    expect(addModel(['A12'], ' a12 ')).toEqual(['A12']);
    expect(addModel(['A12'], 'Note 8')).toEqual(['A12', 'Note 8']);
    expect(addModel([], '  ')).toEqual([]);
  });
});

describe('item form helpers', () => {
  it('suggests a name the way the shop writes it: company, model, then the category', async () => {
    const { suggestName } = await import('../src/modules/inventory/lib/itemForm');
    expect(suggestName('شاشة', { brand: '', models: [] })).toBe('');
    expect(suggestName('شاشة', { brand: 'Honor', models: [] })).toBe('Honor شاشة');
    expect(suggestName('شاشة', { brand: 'Honor', models: ['X6A'] })).toBe('Honor X6A شاشة');
    expect(suggestName('بطارية', { brand: 'Huawei', models: ['Y7 2019'] })).toBe('Huawei Y7 2019 بطارية');
    expect(suggestName('شاشة', { brand: 'Honor', models: ['Honor X6A'] })).toBe('Honor X6A شاشة');       // the brand is not repeated
    expect(suggestName('شاشة', { brand: '', models: ['A12'] })).toBe('A12 شاشة');
    expect(suggestName(undefined, { brand: 'Honor', models: ['X6A'] })).toBe('');
  });
});

describe('duplicate detection (same company + category + name)', () => {
  const stock = [
    { name: 'شاشة SAM A17', brand: 'SAM', categoryId: 1 },
    { name: 'شاشة OPPO A17', brand: 'OPPO', categoryId: 1 },
    { name: 'بطارية OPPO A17', brand: 'OPPO', categoryId: 2 },
  ];
  it('A17 of another company is not a duplicate', async () => {
    const { findDuplicates } = await import('../src/modules/inventory/lib/itemForm');
    expect(findDuplicates(stock, { name: 'A17', brand: 'OPPO', categoryId: 1 }).map((x) => x.name)).toEqual(['شاشة OPPO A17']);
    expect(findDuplicates(stock, { name: 'A17', brand: 'Oppo ', categoryId: 1 })).toHaveLength(1);      // case and spaces ignored
    expect(findDuplicates(stock, { name: 'A17', brand: 'Honor', categoryId: 1 })).toEqual([]);
    expect(findDuplicates(stock, { name: 'A17', brand: 'OPPO', categoryId: 3 })).toEqual([]);           // other category
    expect(findDuplicates(stock, { name: 'شاشة OPPO A17', brand: 'OPPO', categoryId: 1 })).toHaveLength(1);
  });
  it('without a brand nothing is called a duplicate; the other-brands hint lists same-name items', async () => {
    const { findDuplicates, sameNameOtherBrands } = await import('../src/modules/inventory/lib/itemForm');
    expect(findDuplicates(stock, { name: 'A17', brand: '', categoryId: 1 })).toEqual([]);
    expect(sameNameOtherBrands(stock, { name: 'A17', categoryId: 1 }).map((x) => x.brand)).toEqual(['SAM', 'OPPO']);
  });
});

describe('duplicate detection compares whole words, not pieces of a word', () => {
  const stock = [
    { name: 'C30S', brand: 'REALME', categoryId: 1 },
    { name: 'شاشة REALME C3', brand: 'REALME', categoryId: 1 },
    { name: 'A17 Pro', brand: 'OPPO', categoryId: 1 },
  ];
  it('C3 is not C30S (the reported bug)', async () => {
    const { findDuplicates, sameModelName } = await import('../src/modules/inventory/lib/itemForm');
    expect(findDuplicates(stock.slice(0, 1), { name: 'C3', brand: 'REALME', categoryId: 1 })).toEqual([]);
    expect(sameModelName('C3', 'C30S')).toBe(false);
    expect(sameModelName('C3', 'C35')).toBe(false);
    expect(sameModelName('A1', 'A12')).toBe(false);
  });
  it('real duplicates are still caught', async () => {
    const { findDuplicates, sameModelName } = await import('../src/modules/inventory/lib/itemForm');
    expect(findDuplicates(stock, { name: 'C3', brand: 'REALME', categoryId: 1 }).map((x) => x.name)).toEqual(['شاشة REALME C3']);
    expect(sameModelName('c3', ' C3 ')).toBe(true);
    expect(sameModelName('Y7 2019', 'Huawei Y7 2019 شاشة')).toBe(true);
  });
  it('variant words make another product', async () => {
    const { sameModelName } = await import('../src/modules/inventory/lib/itemForm');
    expect(sameModelName('A17', 'A17 Pro')).toBe(false);
    expect(sameModelName('A17', 'A17 5G')).toBe(false);
    expect(sameModelName('A17', 'شاشة A17')).toBe(true);
  });
});

