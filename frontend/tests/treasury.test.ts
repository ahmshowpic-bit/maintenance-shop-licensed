import { describe, expect, it } from 'vitest';
import { dayStartIso, isDay, nextDayStartIso } from '../src/modules/treasury/lib/range';

describe('treasury date range (Cairo days → UTC instants)', () => {
  it('summer days start at 21:00 UTC of the previous day (UTC+3)', () => {
    expect(dayStartIso('2026-10-10')).toBe('2026-10-09T21:00:00.000Z');
    expect(dayStartIso('2026-07-01')).toBe('2026-06-30T21:00:00.000Z');
  });
  it('winter days start at 22:00 UTC of the previous day (UTC+2)', () => {
    expect(dayStartIso('2026-01-15')).toBe('2026-01-14T22:00:00.000Z');
  });
  it('the upper bound is the start of the next day, across month, year and DST changes', () => {
    expect(nextDayStartIso('2026-10-10')).toBe('2026-10-10T21:00:00.000Z');
    expect(nextDayStartIso('2026-12-31')).toBe('2026-12-31T22:00:00.000Z');
    expect(nextDayStartIso('2026-10-30')).toBe('2026-10-30T22:00:00.000Z');   // Oct 31st starts after DST ends → UTC+2
  });
  it('validates the day text from the URL', () => {
    expect(isDay('2026-10-10')).toBe(true);
    for (const bad of [null, '', '10/10/2026', '2026-13-45', 'abc']) expect(isDay(bad), String(bad)).toBe(false);
  });
});
