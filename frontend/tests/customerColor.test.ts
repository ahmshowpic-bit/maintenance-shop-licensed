import { describe, expect, it } from 'vitest';
import { CUSTOMER_COLORS, customerColor, customerInitial, repairsLabel } from '../src/modules/customers/lib/customerColor';

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
const onWhite = (hex: string) => 1.05 / (lum(hex) + 0.05);

describe('customerColor', () => {
  it('gives the same name the same colour every time', () => {
    expect(customerColor('محمد فتحي')).toEqual(customerColor('  محمد فتحي '));
    expect(customerColor('Ahmed')).toEqual(customerColor('ahmed'));
  });
  it('spreads different names over the palette', () => {
    const names = ['a15', 'احمد ياسر', 'جوزيف', 'قلته', 'عبدالله', 'ايات محمود', 'ميدو', 'بنت', 'محمد كرم', 'عمرو عبد الرحيم'];
    expect(new Set(names.map((n) => customerColor(n).from)).size).toBeGreaterThanOrEqual(4);
  });
  it('keeps white text readable on both ends of every colour', () => {
    for (const c of CUSTOMER_COLORS) { expect(onWhite(c.from)).toBeGreaterThanOrEqual(4.5); expect(onWhite(c.to)).toBeGreaterThanOrEqual(4.5); }
  });
  it('takes the first letter, and survives an empty name', () => {
    expect(customerInitial(' a15')).toBe('A');
    expect(customerInitial('احمد')).toBe('ا');
    expect(customerInitial('  ')).toBe('؟');
  });
  it('words the number of repairs', () => {
    expect(repairsLabel(1)).toBe('عملية واحدة');
    expect(repairsLabel(2)).toBe('عمليتان');
    expect(repairsLabel(5)).toBe('5 عمليات');
    expect(repairsLabel(12)).toBe('12 عملية');
  });
});
