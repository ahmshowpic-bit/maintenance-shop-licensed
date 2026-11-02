import { describe, expect, it } from 'vitest';
import { formatDeviceCode, latinDigits, parseDeviceNumber } from '../src/lib/deviceCode';
import { KEYS, SHORTCUT_GROUPS, matchesCombo } from '../src/lib/hotkeys';

describe('the number on the sticker', () => {
  it('"25" is DV-0025, however it is typed', () => {
    for (const s of ['25', ' 25 ', 'dv25', 'DV25', 'dv 25', 'DV-25', 'DV-0025', '٢٥', '٠٠٢٥']) {
      expect(parseDeviceNumber(s)).toEqual({ number: 25, code: 'DV-0025' });
    }
  });
  it('keeps numbers longer than four digits', () => {
    expect(parseDeviceNumber('12345')?.code).toBe('DV-12345');
    expect(formatDeviceCode(7)).toBe('DV-0007');
  });
  it('rejects what is not a device number', () => {
    for (const s of ['', '   ', '0', '000', 'abc', '25a', 'DV-', 'DV-A1', '1234567890', '2 5 x']) expect(parseDeviceNumber(s)).toBeNull();
  });
  it('turns Arabic-Indic digits into Latin ones', () => {
    expect(latinDigits('٠١٢٣٤٥٦٧٨٩ 7')).toBe('0123456789 7');
  });
});

describe('F6 shortcut', () => {
  const ev = (code: string, o: Partial<{ ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) =>
    ({ code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });
  it('matches F6 alone and is listed in the help (F1)', () => {
    expect(matchesCombo(ev('F6'), KEYS.findDevice)).toBe(true);
    expect(matchesCombo(ev('F6', { ctrlKey: true }), KEYS.findDevice)).toBe(false);
    expect(SHORTCUT_GROUPS.some((g) => g.items.some((i) => i.keys.includes('F6')))).toBe(true);
  });
  it('does not clash with another shortcut', () => {
    const others = Object.entries(KEYS).filter(([k]) => k !== 'findDevice');
    expect(others.some(([, c]) => matchesCombo(ev('F6'), c))).toBe(false);
  });
});
