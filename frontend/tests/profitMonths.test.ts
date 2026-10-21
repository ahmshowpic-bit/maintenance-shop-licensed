import { describe, expect, it } from 'vitest';
import { compareWithMonth } from '../src/modules/treasury/lib/compare';
import { previousMonths, sameSpan } from '../src/modules/treasury/lib/months';

describe('previousMonths', () => {
  it('offers no month when the program has only been used this month', () => {
    expect(previousMonths('2026-10-03', '2026-10-21')).toEqual([]);
    expect(previousMonths(null, '2026-10-21')).toEqual([]);
  });
  it('lists only months from the first use, newest first', () => {
    expect(previousMonths('2026-08-15', '2026-10-21').map((m) => m.key)).toEqual(['2026-09', '2026-08']);
    expect(previousMonths('2026-08-15', '2026-10-21')[0]?.name).toBe('سبتمبر');
  });
  it('crosses the year boundary and adds the year to months of other years', () => {
    const m = previousMonths('2025-11-02', '2026-01-10');
    expect(m.map((x) => x.key)).toEqual(['2025-12', '2025-11']);
    expect(m[0]?.name).toBe('ديسمبر 2025');
  });
  it('never offers more than the cap', () => {
    expect(previousMonths('2020-01-01', '2026-10-21', 12)).toHaveLength(12);
  });
});

describe('sameSpan', () => {
  it('takes the same first days of the chosen month', () => {
    expect(sameSpan('2026-09', '2026-10-21')).toEqual({ from: '2026-09-01', to: '2026-09-21' });
  });
  it('is cut at the end of a shorter month', () => {
    expect(sameSpan('2026-02', '2026-10-31')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });
});

describe('compareWithMonth', () => {
  it('says plainly when the other month has no earnings (no fake percentage)', () => {
    expect(compareWithMonth(199500, 0, 'سبتمبر')).toEqual({ dir: 'none', text: 'لا توجد أرباح في سبتمبر للمقارنة' });
    expect(compareWithMonth(199500, -500, 'سبتمبر').dir).toBe('none');
  });
  it('gives a percentage and the other month figure when there is one', () => {
    const up = compareWithMonth(120000, 100000, 'سبتمبر');
    expect(up).toMatchObject({ dir: 'up', text: '↑ 20% عن سبتمبر' });
    expect(up.detail).toContain('1,000');
    expect(compareWithMonth(80000, 100000, 'سبتمبر')).toMatchObject({ dir: 'down', text: '↓ 20% عن سبتمبر' });
    expect(compareWithMonth(100000, 100000, 'سبتمبر')).toMatchObject({ dir: 'same', text: 'مثل سبتمبر' });
  });
});
