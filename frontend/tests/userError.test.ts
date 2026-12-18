import { describe, expect, it } from 'vitest';
import { GENERIC_ERROR, userErrorText } from '@/lib/userError';

describe('userErrorText', () => {
  it('passes a customer sentence through unchanged', () => {
    expect(userErrorText(new Error('المبلغ أكبر من المتبقي.'))).toBe('المبلغ أكبر من المتبقي.');
    expect(userErrorText(new Error('تعذّر الاتصال بـ Google. تحقق من الإنترنت وحاول مرة أخرى.')))
      .toBe('تعذّر الاتصال بـ Google. تحقق من الإنترنت وحاول مرة أخرى.');
  });

  it('never shows a technical message', () => {
    for (const raw of ['fetch_failed', 'Network Error', 'SQLITE_CONSTRAINT: UNIQUE constraint failed: items.name_norm',
      'تعذّر الاتصال [network | ENOTFOUND]', 'HTTP 500 error', '', '   ']) {
      expect(userErrorText(new Error(raw))).toBe(GENERIC_ERROR);
    }
    expect(userErrorText(undefined)).toBe(GENERIC_ERROR);
    expect(userErrorText({ code: 'X' }, 'تعذّر الحفظ.')).toBe('تعذّر الحفظ.');
  });
});
