import { describe, expect, it } from 'vitest';
import { brandKey, brandTheme, findBrand, MAJOR_BRANDS, NEUTRAL_THEME } from '../src/modules/inventory/lib/brands';

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };

describe('brands', () => {
  it('treats spellings of one company as one', () => {
    expect(brandKey('  Samsung ')).toBe('samsung');
    for (const n of ['SAMSUNG', 'Samsung', 'samsung', 'سامسونج']) expect(findBrand(n)?.name).toBe('SAMSUNG');
    for (const n of ['Apple', 'iphone', 'ابل', 'ايفون']) expect(findBrand(n)?.name).toBe('IPHONE');
    expect(findBrand('أوبو')?.name).toBe('OPPO');
  });
  it('knows nothing about companies outside the list', () => {
    expect(findBrand('Lenovo')).toBeNull();
    expect(findBrand('')).toBeNull();
    expect(findBrand(null)).toBeNull();
    expect(brandTheme('Lenovo')).toEqual(NEUTRAL_THEME);
  });
  it('gives Samsung blue and Apple black', () => {
    expect(brandTheme('Samsung').bg).toBe('#1D4ED8');
    expect(brandTheme('Apple').bg).toBe('#111827');
  });
  it('keeps every badge readable and visible against the white page', () => {
    for (const t of [...MAJOR_BRANDS.map((b) => b.theme), NEUTRAL_THEME]) {
      expect(contrast(t.fg, t.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.border, '#FFFFFF')).toBeGreaterThanOrEqual(1.4);   // the edge (or the fill) must separate it from the page
    }
  });
});
