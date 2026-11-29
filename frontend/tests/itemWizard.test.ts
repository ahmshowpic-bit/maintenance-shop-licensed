import { afterEach, describe, expect, it } from 'vitest';
import { getItemMode, setItemMode } from '../src/lib/itemMode';
import { emptyItemForm, suggestName, toCreatePayload, type ItemFormState } from '../src/modules/inventory/lib/itemForm';
import {
  blockedNote, IS_CATEGORY, IS_EXTRA, IS_NAME, IS_PRICES, IS_REVIEW, ITEM_MSG, ITEM_STEP_COUNT, itemReviewRows, profitView, withPendingModel,
} from '../src/modules/inventory/lib/itemWizard';

const f = (p: Partial<ItemFormState> = {}): ItemFormState => ({ ...emptyItemForm(null), ...p });

describe('new item wizard: steps and blocking', () => {
  it('has the five Android steps', () => { expect(ITEM_STEP_COUNT).toBe(5); });
  it('category is required; Next stays disabled with a reason', () => {
    expect(blockedNote(IS_CATEGORY, f())).toBe(ITEM_MSG.chooseCategory);
    expect(blockedNote(IS_CATEGORY, f({ categoryId: 3 }))).toBeNull();
  });
  it('the name is required (blank counts as empty)', () => {
    expect(blockedNote(IS_NAME, f({ categoryId: 1, name: '   ' }))).toBe(ITEM_MSG.nameRequired);
    expect(blockedNote(IS_NAME, f({ categoryId: 1, name: 'شاشة A12' }))).toBeNull();
    expect(blockedNote(IS_NAME, f({ categoryId: 1, name: 'x', brand: '' }))).toBeNull();   // company optional
  });
  it('wholesale and sale price are required; the opening quantity must be a whole number', () => {
    expect(blockedNote(IS_PRICES, f())).toBe(ITEM_MSG.costRequired);
    expect(blockedNote(IS_PRICES, f({ purchasePrice: 10000 }))).toBe(ITEM_MSG.sellRequired);
    expect(blockedNote(IS_PRICES, f({ purchasePrice: 10000, sellPrice: 15000 }))).toBeNull();
    expect(blockedNote(IS_PRICES, f({ purchasePrice: 0, sellPrice: 0 }))).toBeNull();              // zero is a typed price
    expect(blockedNote(IS_PRICES, f({ purchasePrice: 1, sellPrice: 2, openingQuantity: '1.5' }))).toBe(ITEM_MSG.openingInt);
    expect(blockedNote(IS_PRICES, f({ purchasePrice: 1, sellPrice: 2, openingQuantity: '-2' }))).toBe(ITEM_MSG.openingInt);
    expect(blockedNote(IS_PRICES, f({ purchasePrice: 1, sellPrice: 2, openingQuantity: '٥' }))).toBeNull();   // Arabic digits accepted
    expect(blockedNote(IS_PRICES, f({ purchasePrice: 1, sellPrice: 2, openingQuantity: '' }))).toBeNull();
  });
  it('minimum quantity must be a whole number; extra details are otherwise optional', () => {
    expect(blockedNote(IS_EXTRA, f({ minQuantity: 'abc' }))).toBe(ITEM_MSG.minInt);
    expect(blockedNote(IS_EXTRA, f({ minQuantity: '' }))).toBeNull();
    expect(blockedNote(IS_EXTRA, f())).toBeNull();
  });
  it('the review runs the full validation (the same one the classic form saves with)', () => {
    expect(blockedNote(IS_REVIEW, f())).not.toBeNull();
    expect(blockedNote(IS_REVIEW, f({ categoryId: 1, name: 'ن', purchasePrice: 1, sellPrice: 2 }))).toBeNull();
  });
});

describe('new item wizard: models, suggested name, profit', () => {
  it('a model still being typed is counted; duplicates (any case) and blanks are ignored', () => {
    expect(withPendingModel(f({ models: ['A12'] }), 'Note 8').models).toEqual(['A12', 'Note 8']);
    expect(withPendingModel(f({ models: ['A12'] }), ' a12 ').models).toEqual(['A12']);
    expect(withPendingModel(f({ models: ['A12'] }), '   ').models).toEqual(['A12']);
  });
  it('suggested name = company + first model + category, like Android', () => {
    expect(suggestName('شاشة', { brand: 'Honor', models: ['X6A', 'X6'] })).toBe('Honor X6A شاشة');
    expect(suggestName('شاشة', { brand: 'Samsung', models: ['Samsung A12'] })).toBe('Samsung A12 شاشة');   // company already in the model: not repeated
    expect(suggestName('بطارية', { brand: '', models: ['A12'] })).toBe('A12 بطارية');
    expect(suggestName('شاشة', { brand: '', models: [] })).toBe('');
    expect(suggestName(undefined, { brand: 'Honor', models: ['X6A'] })).toBe('');
  });
  it('profit / loss / zero per piece', () => {
    expect(profitView(f())).toEqual({ kind: 'none' });
    expect(profitView(f({ purchasePrice: 10000 }))).toEqual({ kind: 'none' });
    expect(profitView(f({ purchasePrice: 10000, sellPrice: 13000 }))).toEqual({ kind: 'profit', amount: 3000, percent: 30 });
    expect(profitView(f({ purchasePrice: 10000, sellPrice: 8000 }))).toEqual({ kind: 'loss', amount: 2000, percent: -20 });
    expect(profitView(f({ purchasePrice: 10000, sellPrice: 10000 })).kind).toBe('zero');
    expect(profitView(f({ purchasePrice: 0, sellPrice: 500 }))).toEqual({ kind: 'profit', amount: 500, percent: null });
  });
});

describe('new item wizard: payload and review', () => {
  const base = f({ categoryId: 2, name: ' شاشة Honor X6A ', brand: 'Honor', purchasePrice: 25000, sellPrice: 32500, models: ['X6A'] });
  it('payload is the classic form payload: openingQuantity only when > 0, screen fields null outside screens', () => {
    const p = toCreatePayload({ ...base, openingQuantity: '5', screenType: 'OLED', hasFrame: 'yes' }, false);
    expect(p).toMatchObject({ name: 'شاشة Honor X6A', categoryId: 2, brand: 'Honor', purchasePrice: 25000, sellPrice: 32500, openingQuantity: 5, screenType: null, hasFrame: null, compatibleModels: ['X6A'], minQuantity: 1, condition: 'new', origin: null, internalCode: null, notes: null });
    expect('openingQuantity' in toCreatePayload({ ...base, openingQuantity: '0' }, false)).toBe(false);
    expect('openingQuantity' in toCreatePayload({ ...base, openingQuantity: '' }, false)).toBe(false);
    expect(toCreatePayload({ ...base, openingQuantity: '٣' }, false).openingQuantity).toBe(3);
    const s = toCreatePayload({ ...base, screenType: 'OLED', hasFrame: 'no' }, true);
    expect([s.screenType, s.hasFrame]).toEqual(['OLED', false]);
  });
  it('review lists what will be saved and dashes for empty parts', () => {
    const r = itemReviewRows(f({ categoryId: 2, name: 'ن', purchasePrice: 10000, sellPrice: 15000 }), 'شاشة');
    const get = (l: string) => r.find((x) => x.label === l)?.value;
    expect([get('التصنيف'), get('الشركة'), get('الاسم'), get('سعر الجملة'), get('سعر البيع'), get('الكمية الموجودة'), get('الموديلات المتوافقة')]).toEqual(['شاشة', '—', 'ن', '100 ج.م', '150 ج.م', '0', '—']);
    expect(itemReviewRows(f({ models: ['A', 'B'], openingQuantity: '4', screenType: 'LCD', hasFrame: 'yes', internalCode: 'X1', notes: 'م' }), 'شاشة').map((x) => x.label)).toEqual(
      expect.arrayContaining(['نوع الشاشة', 'الإطار', 'الكود الداخلي', 'ملاحظات']));
  });
});

describe('item mode (wizard default, classic stays selectable)', () => {
  const store = new Map<string, string>();
  const g = globalThis as { localStorage?: unknown };
  afterEach(() => { delete g.localStorage; store.clear(); });
  it('defaults to the wizard, remembers the classic choice, survives broken storage', () => {
    expect(getItemMode()).toBe('wizard');
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    setItemMode('classic'); expect(getItemMode()).toBe('classic');
    setItemMode('wizard'); expect(getItemMode()).toBe('wizard');
    g.localStorage = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
    expect(getItemMode()).toBe('wizard'); expect(() => setItemMode('classic')).not.toThrow();
  });
});
