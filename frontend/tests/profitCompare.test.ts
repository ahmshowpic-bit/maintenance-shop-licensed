import { describe, expect, it } from 'vitest';
import { compareEarned, previousMonthSameSpan } from '../src/modules/treasury/lib/compare';

describe('previous month, same span', () => {
  it('is the first N days of last month, N = days elapsed this month', () => {
    expect(previousMonthSameSpan('2026-10-21')).toEqual({ from: '2026-09-01', to: '2026-09-21' });
    expect(previousMonthSameSpan('2026-10-01')).toEqual({ from: '2026-09-01', to: '2026-09-01' });
  });
  it('is cut at the end of a shorter last month, and crosses the year', () => {
    expect(previousMonthSameSpan('2026-03-31')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(previousMonthSameSpan('2026-01-15')).toEqual({ from: '2025-12-01', to: '2025-12-15' });
  });
});

describe('compareEarned', () => {
  it('says nothing when neither period earned', () => expect(compareEarned(0, 0)).toBeNull());
  it('gives a percentage against a positive baseline', () => {
    expect(compareEarned(11200, 10000)).toEqual({ dir: 'up', text: '↑ 12% عن نفس الفترة من الشهر الماضي' });
    expect(compareEarned(7500, 10000)?.dir).toBe('down');
    expect(compareEarned(7500, 10000)?.text).toContain('25%');
    expect(compareEarned(10000, 10000)?.dir).toBe('same');
  });
  it('talks in money when there is no positive baseline (a percentage would be meaningless)', () => {
    const t = compareEarned(15000, 0);
    expect(t?.dir).toBe('up'); expect(t?.text).toContain('150'); expect(t?.text).not.toContain('%');
    expect(compareEarned(0, -2000)?.dir).toBe('up');
  });
});
