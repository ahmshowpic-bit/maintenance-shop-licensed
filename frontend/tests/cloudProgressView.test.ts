import { describe, expect, it } from 'vitest';
import { cloudProgressView, forwardOnly, refreshProgressView } from '../src/modules/settings/lib/cloudProgress';

describe('cloudProgressView', () => {
  it('idle: nothing; busy without numbers: 0%', () => {
    expect(cloudProgressView(null, false)).toBeNull();
    expect(cloudProgressView(null, true)).toEqual({ label: 'جارٍ تجهيز النسخة…', percent: 0 });
  });
  it('upload and download show percent and sizes, never above 100 or below 0', () => {
    const up = cloudProgressView({ phase: 'uploading', percent: 250, sent: 5 * 1048576, total: 10 * 1048576 }, true)!;
    expect(up.percent).toBe(100); expect(up.label).toContain('رفع'); expect(up.label).toContain('م.ب');
    const down = cloudProgressView({ phase: 'downloading', percent: -4, sent: 0, total: 4 * 1048576 }, true)!;
    expect(down.percent).toBe(0); expect(down.label).toContain('تنزيل');
    expect(cloudProgressView({ phase: 'uploading', percent: Number.NaN, sent: 0, total: 0 }, true)!.percent).toBe(0);
  });
  it('verifying step', () => { expect(cloudProgressView({ phase: 'verifying', percent: 100, sent: 1, total: 1 }, true)!.label).toContain('فحص'); });
  it('forwardOnly: never backwards inside an operation, restarts from 0 for the next one', () => {
    const v = (percent: number) => cloudProgressView({ phase: 'uploading', percent, sent: 1, total: 2 }, true);
    let r = forwardOnly(0, v(40)); expect(r.view!.percent).toBe(40);
    r = forwardOnly(r.kept, v(25)); expect(r.view!.percent).toBe(40);
    r = forwardOnly(r.kept, v(70)); expect(r.view!.percent).toBe(70);
    r = forwardOnly(r.kept, null); expect(r.view).toBeNull(); expect(r.kept).toBe(0);
    r = forwardOnly(r.kept, v(5)); expect(r.view!.percent).toBe(5);
  });
  it('refresh bar: nothing when idle, a real 0% at the start, listing numbers move it, Drive-backup numbers are ignored', () => {
    expect(refreshProgressView(null, false)).toBeNull();
    expect(refreshProgressView(null, true)!.percent).toBe(0);
    expect(refreshProgressView({ phase: 'uploading', percent: 60, sent: 1, total: 2 }, true)!.percent).toBe(0);
    const v = refreshProgressView({ phase: 'listing', percent: 50, sent: 2, total: 4 }, true)!;
    expect(v.percent).toBe(50); expect(v.label).toContain('تحديث القائمة');
  });
});

describe('checking phase (verify before delete)', () => {
  it('shows the check label at 100% and is not the refresh bar', () => {
    const v = cloudProgressView({ phase: 'checking', percent: 100, sent: 5, total: 5 }, true)!;
    expect(v.percent).toBe(100); expect(v.label).toContain('التأكد من النسخة على Drive');
    expect(refreshProgressView({ phase: 'checking', percent: 100, sent: 5, total: 5 }, true)!.percent).toBe(0);
  });
});
