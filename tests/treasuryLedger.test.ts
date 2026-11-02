import { describe, expect, it } from 'vitest';
import { dayLabel, groupByDay, visibleNote } from '../src/modules/treasury/lib/ledger';
import { addDays, matchPreset, presetRange } from '../src/modules/treasury/lib/range';

describe('quick date ranges', () => {
  const today = '2026-10-21';
  it('does calendar arithmetic across month and year ends', () => {
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
  it('maps every button to its days', () => {
    expect(presetRange('all', today)).toEqual({ from: null, to: null });
    expect(presetRange('today', today)).toEqual({ from: today, to: today });
    expect(presetRange('last7', today)).toEqual({ from: '2026-10-15', to: today });
    expect(presetRange('month', today)).toEqual({ from: '2026-10-01', to: today });
    expect(presetRange('lastMonth', today)).toEqual({ from: '2026-09-01', to: '2026-09-30' });
    expect(presetRange('lastMonth', '2026-01-10')).toEqual({ from: '2025-12-01', to: '2025-12-31' });
  });
  it('recognises the active button, and "custom" for any other dates', () => {
    expect(matchPreset(null, null, today)).toBe('all');
    expect(matchPreset('2026-10-15', today, today)).toBe('last7');
    expect(matchPreset('2026-10-02', '2026-10-09', today)).toBe('custom');
    expect(matchPreset('2026-10-02', null, today)).toBe('custom');
  });
});

describe('ledger grouping', () => {
  it('groups consecutive rows by Cairo day with the day\'s net (a late-evening UTC time still belongs to the Cairo day)', () => {
    const rows = [
      { createdAt: '2026-10-20T21:30:00.000Z', amount: 100 },   // 00:30 on the 21st in Cairo
      { createdAt: '2026-10-20T10:00:00.000Z', amount: -30 },   // 13:00 on the 20th
      { createdAt: '2026-10-20T08:00:00.000Z', amount: 50 },
    ];
    const g = groupByDay(rows);
    expect(g.map((x) => [x.day, x.net, x.rows.length])).toEqual([['2026-10-21', 100, 1], ['2026-10-20', 20, 2]]);
  });
  it('labels today and yesterday in words', () => {
    expect(dayLabel('2026-10-21', '2026-10-21')).toBe('اليوم');
    expect(dayLabel('2026-10-20', '2026-10-21')).toBe('أمس');
    expect(dayLabel('2026-10-10', '2026-10-21')).toMatch(/10/);
  });
  it('hides a note that only repeats the reference', () => {
    expect(visibleNote('عملية صيانة DV-0028', 'DV-0028')).toBeNull();
    expect(visibleNote('سحب للإيجار', null)).toBe('سحب للإيجار');
    expect(visibleNote('سحب للإيجار', 'DV-0028')).toBe('سحب للإيجار');
    expect(visibleNote('  ', null)).toBeNull();
  });
});
