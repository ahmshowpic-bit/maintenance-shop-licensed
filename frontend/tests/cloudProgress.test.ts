import { describe, expect, it } from 'vitest';
import { cloudProgressView } from '../src/modules/settings/lib/cloudProgress';

describe('Drive backup progress', () => {
  it('shows nothing when no backup is running', () => {
    expect(cloudProgressView(null, false)).toBeNull();
    expect(cloudProgressView(undefined, false)).toBeNull();
  });
  it('shows a moving label with the real percentage while uploading', () => {
    expect(cloudProgressView({ phase: 'packing', percent: 0, sent: 0, total: 0 }, true)).toEqual({ label: 'جارٍ تجهيز النسخة…', percent: 0 });
    expect(cloudProgressView({ phase: 'uploading', percent: 0, sent: 0, total: 400 }, true)!.label).toContain('0%');
    expect(cloudProgressView({ phase: 'uploading', percent: 42, sent: 168, total: 400 }, true)).toMatchObject({ percent: 42 });
    expect(cloudProgressView({ phase: 'uploading', percent: 42, sent: 168, total: 400 }, true)!.label).toMatch(/^جارٍ الرفع على Drive… 42%/);
    expect(cloudProgressView({ phase: 'cleanup', percent: 100, sent: 400, total: 400 }, true)).toEqual({ label: 'تنظيف النسخ القديمة على Drive…', percent: 100 });
  });
  it('is indeterminate (no number) while busy before the first progress arrives', () => {
    expect(cloudProgressView(null, true)).toEqual({ label: 'جارٍ النسخ…', percent: null });
  });
  it('keeps the bar inside 0-100 even with a bad number', () => {
    expect(cloudProgressView({ phase: 'uploading', percent: 130, sent: 0, total: 0 }, true)!.percent).toBe(100);
    expect(cloudProgressView({ phase: 'uploading', percent: -5, sent: 0, total: 0 }, true)!.percent).toBe(0);
    expect(cloudProgressView({ phase: 'uploading', percent: Number.NaN, sent: 0, total: 0 }, true)!.percent).toBe(0);
  });
});
