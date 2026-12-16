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
    // the label the card actually shows (cloudProgress.ts): the older «جارٍ الرفع على Drive…» was replaced when the wording
    // was aligned with the phone's, and this expectation was never updated
    expect(cloudProgressView({ phase: 'uploading', percent: 42, sent: 168, total: 400 }, true)!.label).toMatch(/^جارٍ رفع النسخة… 42%/);
    expect(cloudProgressView({ phase: 'cleanup', percent: 100, sent: 400, total: 400 }, true)).toEqual({ label: 'تنظيف النسخ القديمة على Drive…', percent: 100 });
  });
  it('shows a real 0% bar, not a fake animation, while busy before the first progress arrives', () => {
    // the card draws a real 0% bar until the first number arrives (see cloudProgress.ts), never an indeterminate one
    expect(cloudProgressView(null, true)).toEqual({ label: 'جارٍ تجهيز النسخة…', percent: 0 });
  });
  it('keeps the bar inside 0-100 even with a bad number', () => {
    expect(cloudProgressView({ phase: 'uploading', percent: 130, sent: 0, total: 0 }, true)!.percent).toBe(100);
    expect(cloudProgressView({ phase: 'uploading', percent: -5, sent: 0, total: 0 }, true)!.percent).toBe(0);
    expect(cloudProgressView({ phase: 'uploading', percent: Number.NaN, sent: 0, total: 0 }, true)!.percent).toBe(0);
  });
});
