import { describe, expect, it } from 'vitest';
import { backupIsStale, daysSince, formatBytes, validateNewPassword } from '../src/modules/settings/lib/backupForm';

describe('backup form helpers', () => {
  it('needs a password of 6+ characters that matches its confirmation', () => {
    expect(validateNewPassword('123', '123').password).toBeTruthy();
    expect(validateNewPassword('12345', '12345').password).toBeTruthy();
    expect(validateNewPassword('12ab', '12ab').password).toBeTruthy();
    expect(validateNewPassword('1234', '1235').confirm).toBeTruthy();
    expect(validateNewPassword('1234', '1234')).toEqual({});
  });
  it('formats sizes', () => {
    expect(formatBytes(500)).toBe('500 بايت');
    expect(formatBytes(2048)).toBe('2 ك.ب');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 م.ب');
    expect(formatBytes(50 * 1024 * 1024)).toBe('50 م.ب');
  });
  it('counts days since the last backup and nags after a week', () => {
    const now = new Date('2026-10-12T12:00:00Z');
    expect(daysSince(null, now)).toBeNull();
    expect(daysSince('2026-10-12T01:00:00Z', now)).toBe(0);
    expect(daysSince('2026-10-05T12:00:00Z', now)).toBe(7);
    expect(backupIsStale(null, now)).toBe(true);
    expect(backupIsStale('2026-10-10T00:00:00Z', now)).toBe(false);
    expect(backupIsStale('2026-10-05T12:00:00Z', now)).toBe(true);
  });
});
