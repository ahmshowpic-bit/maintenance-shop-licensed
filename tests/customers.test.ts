import { describe, expect, it } from 'vitest';
import { devicesLabel } from '../src/modules/customers/lib/devicesLabel';

describe('devicesLabel', () => {
  it('words the number of devices the way people say it', () => {
    expect(devicesLabel(2)).toBe('عميل له جهازين');
    expect(devicesLabel(3)).toBe('عميل له 3 أجهزة');
    expect(devicesLabel(4)).toBe('عميل له 4 أجهزة');
    expect(devicesLabel(10)).toBe('عميل له 10 أجهزة');
    expect(devicesLabel(11)).toBe('عميل له 11 جهاز');
  });
});
