import { describe, expect, it } from 'vitest';
import { cloudProgressView } from '../src/modules/settings/lib/cloudProgress';

describe('cloudProgressView', () => {
  it('idle: nothing; busy without numbers: indeterminate', () => {
    expect(cloudProgressView(null, false)).toBeNull();
    expect(cloudProgressView(null, true)).toEqual({ label: 'جارٍ النسخ…', percent: null });
  });
  it('upload and download show percent and sizes, never above 100 or below 0', () => {
    const up = cloudProgressView({ phase: 'uploading', percent: 250, sent: 5 * 1048576, total: 10 * 1048576 }, true)!;
    expect(up.percent).toBe(100); expect(up.label).toContain('الرفع'); expect(up.label).toContain('م.ب');
    const down = cloudProgressView({ phase: 'downloading', percent: -4, sent: 0, total: 4 * 1048576 }, true)!;
    expect(down.percent).toBe(0); expect(down.label).toContain('تنزيل');
    expect(cloudProgressView({ phase: 'uploading', percent: Number.NaN, sent: 0, total: 0 }, true)!.percent).toBe(0);
  });
  it('verifying step', () => { expect(cloudProgressView({ phase: 'verifying', percent: 100, sent: 1, total: 1 }, true)!.label).toContain('فحص'); });
});
