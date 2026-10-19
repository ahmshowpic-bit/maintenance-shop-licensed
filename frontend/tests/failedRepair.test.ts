import { describe, expect, it } from 'vitest';
import { FAILED_REASONS, failedNote } from '../src/modules/devices/components/FailedRepairDialog';

describe('failedNote', () => {
  it('records why the device went back unrepaired', () => {
    expect(failedNote('قطعة غير متوفرة', '')).toBe('تعذّر الإصلاح — قطعة غير متوفرة');
    expect(failedNote('أخرى', '  اللوحة محروقة ')).toBe('تعذّر الإصلاح — أخرى — اللوحة محروقة');
  });
  it('always fits the server limit of 300 characters', () => {
    const longest = Math.max(...FAILED_REASONS.map((r) => failedNote(r, 'ا'.repeat(150)).length));
    expect(longest).toBeLessThanOrEqual(300);
  });
});
