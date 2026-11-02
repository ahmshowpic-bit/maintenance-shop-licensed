import { describe, expect, it } from 'vitest';
import { changePct } from '../src/modules/reports/components/ForecastView';
import { monthLabel, shiftMonth } from '../src/modules/home/lib/months';

describe('month comparison helpers', () => {
  it('percent change rounds, and is null when there is nothing to compare with', () => {
    expect(changePct(120, 100)).toBe(20);
    expect(changePct(80, 100)).toBe(-20);
    expect(changePct(100, 100)).toBe(0);
    expect(changePct(50, 0)).toBeNull();
  });
  it('month keys shift across years and read in Arabic', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-11', 3)).toBe('2027-02');
    expect(monthLabel('2026-10')).toBe('أكتوبر 2026');
  });
});
