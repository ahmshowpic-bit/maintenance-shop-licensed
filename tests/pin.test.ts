import { describe, expect, it } from 'vitest';
import { cleanPin, isPin, validateNewPin } from '../src/modules/settings/lib/pinForm';

describe('pin form helpers', () => {
  it('keeps digits only, max 4', () => {
    expect(cleanPin('12a3-45')).toBe('1234');
    expect(cleanPin('٣٤')).toBe('');
    expect(cleanPin('')).toBe('');
  });
  it('accepts exactly 4 digits', () => {
    expect(isPin('0123')).toBe(true);
    expect(isPin('123')).toBe(false);
    expect(isPin('12345')).toBe(false);
    expect(isPin('12a4')).toBe(false);
  });
  it('validates the new PIN and its confirmation', () => {
    expect(validateNewPin('12', '12').pin).toBeTruthy();
    expect(validateNewPin('1234', '1235').confirm).toBeTruthy();
    expect(validateNewPin('1234', '1234')).toEqual({});
  });
});
