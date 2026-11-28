import type { CloudProgress } from '@shared/types/settings';

/** What the Drive card shows while a backup runs: a short Arabic label and a 0-100 bar width (null = indeterminate). */
export interface CloudProgressView { label: string; percent: number | null }

const clamp = (n: number): number => Math.max(0, Math.min(100, Math.round(Number.isFinite(n) ? n : 0)));

/** `busy` is true while the server is packing/uploading, even before the first progress number arrives. */
export function cloudProgressView(p: CloudProgress | null | undefined, busy: boolean): CloudProgressView | null {
  if (!p && !busy) return null;
  if (!p) return { label: 'جارٍ النسخ…', percent: null };
  if (p.phase === 'packing') return { label: 'جارٍ تجهيز النسخة…', percent: 0 };
  if (p.phase === 'uploading') { const percent = clamp(p.percent); return { label: `جارٍ الرفع على Drive… ${percent}%`, percent }; }
  return { label: 'تنظيف النسخ القديمة على Drive…', percent: 100 };
}
