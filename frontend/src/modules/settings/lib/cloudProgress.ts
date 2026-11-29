import type { CloudProgress } from '@shared/types/settings';

/** What the Drive card shows while a backup runs: a short Arabic label and a 0-100 bar width (null = indeterminate). */
export interface CloudProgressView { label: string; percent: number | null }

const mb = (n: number): string => `${(n / 1048576).toLocaleString('ar-EG', { maximumFractionDigits: 1 })} م.ب`;
const clamp = (n: number): number => Math.max(0, Math.min(100, Math.round(Number.isFinite(n) ? n : 0)));

/** `busy` is true while the server is packing/uploading, even before the first progress number arrives. */
export function cloudProgressView(p: CloudProgress | null | undefined, busy: boolean): CloudProgressView | null {
  if (!p && !busy) return null;
  if (!p) return { label: 'جارٍ تجهيز النسخة…', percent: 0 };          // before the first number: a real 0% bar, never a fake animation
  if (p.phase === 'packing') return { label: 'جارٍ تجهيز النسخة…', percent: 0 };
  if (p.phase === 'uploading' || p.phase === 'downloading') {
    const percent = clamp(p.percent);
    const size = p.total > 0 ? ` (${mb(p.sent)} من ${mb(p.total)})` : '';
    return { label: `${p.phase === 'uploading' ? 'جارٍ رفع النسخة' : 'جارٍ تنزيل النسخة'}… ${percent}%${size}`, percent };
  }
  if (p.phase === 'listing') {
    const percent = clamp(p.percent);
    return { label: `جارٍ تحديث القائمة… ${percent}%${p.total > 1 ? ` (${(p.sent).toLocaleString('ar-EG')} من ${p.total.toLocaleString('ar-EG')})` : ''}`, percent };
  }
  if (p.phase === 'checking') return { label: 'جارٍ التأكد من النسخة على Drive قبل مسح أي قديم…', percent: 100 };
  if (p.phase === 'verifying') return { label: 'جارٍ فحص النسخة وتجهيز الاسترجاع…', percent: 100 };
  return { label: 'تنظيف النسخ القديمة على Drive…', percent: 100 };
}

/**
 * One operation = one busy period. Inside it the bar never goes backwards (a late or stale answer cannot pull it back); when nothing runs
 * any more it starts again from 0 for the next operation. `prev` is the highest percent already drawn in this operation (0 at the start).
 */
export function forwardOnly(prev: number, view: CloudProgressView | null): { view: CloudProgressView | null; kept: number } {
  if (!view) return { view: null, kept: 0 };
  const percent = Math.max(prev, view.percent ?? 0);
  return { view: { ...view, percent }, kept: percent };
}

/** The Android-list refresh bar: starts at a real 0%, only the server's own "listing" numbers move it. Drive-backup numbers never show here. */
export function refreshProgressView(p: CloudProgress | null | undefined, fetching: boolean): CloudProgressView | null {
  if (!fetching) return null;
  if (!p || p.phase !== 'listing') return { label: 'جارٍ تحديث القائمة… 0%', percent: 0 };
  return cloudProgressView(p, true);
}
