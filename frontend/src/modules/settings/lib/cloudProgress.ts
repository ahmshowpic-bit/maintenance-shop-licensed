import type { CloudProgress } from '@shared/types/settings';

/** What the Drive card shows while a backup runs: a short Arabic label and a 0-100 bar width (null = indeterminate). */
export interface CloudProgressView { label: string; percent: number | null }

const mb = (n: number): string => `${(n / 1048576).toLocaleString('ar-EG', { maximumFractionDigits: 1 })} م.ب`;
const clamp = (n: number): number => Math.max(0, Math.min(100, Math.round(Number.isFinite(n) ? n : 0)));

/** `busy` is true while the server is packing/uploading, even before the first progress number arrives. */
export function cloudProgressView(p: CloudProgress | null | undefined, busy: boolean): CloudProgressView | null {
  if (!p && !busy) return null;
  if (!p) return { label: 'جارٍ النسخ…', percent: null };
  if (p.phase === 'packing') return { label: 'جارٍ تجهيز النسخة…', percent: 0 };
  if (p.phase === 'uploading' || p.phase === 'downloading') {
    const percent = clamp(p.percent);
    const size = p.total > 0 ? ` (${mb(p.sent)} من ${mb(p.total)})` : '';
    return { label: `${p.phase === 'uploading' ? 'جارٍ الرفع على Drive' : 'جارٍ تنزيل النسخة من Drive'}… ${percent}%${size}`, percent };
  }
  if (p.phase === 'verifying') return { label: 'جارٍ فحص النسخة وتجهيز الاسترجاع…', percent: 100 };
  return { label: 'تنظيف النسخ القديمة على Drive…', percent: 100 };
}
