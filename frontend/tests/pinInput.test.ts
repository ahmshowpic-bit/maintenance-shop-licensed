import { describe, expect, it } from 'vitest';
import { cleanPinDigit, pinBoxes, pinComplete, toAsciiDigits } from '../src/modules/settings/lib/pinInput';

describe('pinInput (restore an Android backup)', () => {
  it('accepts Arabic-Indic and Persian digits and keeps leading zeros', () => {
    expect(toAsciiDigits('٠٤٢٠')).toBe('0420');
    expect(toAsciiDigits('۰۴۲۰')).toBe('0420');
    expect(pinBoxes('٠٤٢٠')).toEqual(['0', '4', '2', '0']);
    expect(pinComplete('٠٤٢٠')).toBe(true);
  });

  it('keeps one digit per box and drops everything else', () => {
    expect(cleanPinDigit('7')).toBe('7');
    expect(cleanPinDigit('a7')).toBe('7');
    expect(cleanPinDigit('123456')).toBe('1234');
    expect(pinBoxes('')).toEqual(['', '', '', '']);
    expect(pinBoxes('04')).toEqual(['0', '4', '', '']);
    expect(pinComplete('042')).toBe(false);
    expect(pinComplete('0420')).toBe(true);
  });
});
