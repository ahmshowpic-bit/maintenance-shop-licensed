import { parseDeviceNumber } from './deviceCode';

/**
 * The device sticker: a small thermal label with the device number BIG, so it can be read from a distance and typed into F6 to find
 * the device. «DV-0025» is printed as «25» (the same number the owner types), with the full code under it and an optional short
 * line (the model). The size and the layout are choices (remembered on this PC) because the sticker rolls differ: the default is the
 * short roll (38 × 12 mm, one-row layout); a 38 × 25 mm roll takes the stacked layout. A page taller than the sticker spills onto TWO stickers.
 * Pure functions + a tiny preferences store; the desktop app prints it silently (electron/label-print.ts).
 */
export const LABEL_W_MM = 38;
export const LABEL_H_MM = 12;   // the common short sticker roll: ONE sticker = one label (the number, the name, the code and the model all on it)
export const LABEL_MIN_MM = 10;
export const LABEL_MAX_MM = 200;

/** full = number + code + model · code = number + code · number = the number only · row = one short row (for a short sticker). */
export type LabelLayout = 'full' | 'code' | 'number' | 'row';
/** showCustomer: the customer's name under the number (when the caller knows it). */
export interface LabelOptions { widthMm: number; heightMm: number; layout: LabelLayout; showCustomer: boolean }
export const DEFAULT_LABEL_OPTIONS: LabelOptions = { widthMm: LABEL_W_MM, heightMm: LABEL_H_MM, layout: 'row', showCustomer: false };
export const LABEL_LAYOUTS: { id: LabelLayout; name: string }[] = [
  { id: 'full', name: 'الرقم + الكود + الموديل' },
  { id: 'code', name: 'الرقم + الكود' },
  { id: 'number', name: 'الرقم فقط (أكبر حجم)' },
  { id: 'row', name: 'صف واحد (للملصق الصغير)' },
];
export const LABEL_SIZE_PRESETS: { id: string; name: string; widthMm: number; heightMm: number }[] = [
  { id: '38x12', name: '3.8 × 1.2 سم (ملصق صغير)', widthMm: 38, heightMm: 12 },
  { id: '38x25', name: '3.8 × 2.5 سم', widthMm: 38, heightMm: 25 },
  { id: '38x15', name: '3.8 × 1.5 سم', widthMm: 38, heightMm: 15 },
  { id: '50x25', name: '5 × 2.5 سم', widthMm: 50, heightMm: 25 },
  { id: '40x30', name: '4 × 3 سم', widthMm: 40, heightMm: 30 },
];

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
const mm = (n: number): string => String(Math.round(n * 100) / 100);

/** Font size (mm) of the big number: fewer digits → bigger, so the label is always filled but never overflows its 38 mm width. */
export function labelNumberSize(digits: number, hasCaption: boolean): number {
  const base = digits <= 2 ? 13 : digits === 3 ? 11.5 : digits === 4 ? 9.5 : digits === 5 ? 7.8 : 6.4;
  return hasCaption ? Math.max(6, base - 1.5) : base;
}

/** A valid size/layout, or the default for anything out of range (a bad saved value must never break printing). */
export function normalizeLabelOptions(o?: Partial<LabelOptions> | null): LabelOptions {
  const ok = (n: unknown, d: number): number => (typeof n === 'number' && Number.isFinite(n) && n >= LABEL_MIN_MM && n <= LABEL_MAX_MM ? n : d);
  const layout = LABEL_LAYOUTS.some((l) => l.id === o?.layout) ? (o?.layout as LabelLayout) : DEFAULT_LABEL_OPTIONS.layout;
  return { widthMm: ok(o?.widthMm, LABEL_W_MM), heightMm: ok(o?.heightMm, LABEL_H_MM), layout, showCustomer: o?.showCustomer === true };
}

/** A label shorter than this cannot hold the stacked layout, it is printed as one row instead. */
const STACK_MIN_H_MM = 18;
/** Width of one big digit, as a fraction of the font size (heavy Arial digits). */
const DIGIT_EM = 0.66;

/** One self-contained HTML page holding exactly one label — it is always ONE page: the page is a hair smaller than the label so rounding can never add a second one. */
export function buildLabelHtml(deviceCode: string, caption?: string | null, options?: Partial<LabelOptions> | null, customer?: string | null): string {
  const { widthMm: W, heightMm: H, layout: chosen, showCustomer } = normalizeLabelOptions(options);
  const number = String(parseDeviceNumber(deviceCode)?.number ?? deviceCode);
  const cap = (chosen === 'full' || chosen === 'row' ? (caption ?? '') : '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const who = showCustomer ? (customer ?? '').replace(/\s+/g, ' ').trim().slice(0, 30) : '';   // the customer's name, under the number
  const layout: LabelLayout = chosen === 'row' || H < STACK_MIN_H_MM ? 'row' : chosen;
  const pageH = H - 0.4;                                   // never exactly the page height: a rounding error would push a line onto a second sticker
  const pad = 0.8;
  const widthFit = (W - 3) / (number.length * DIGIT_EM);   // the number never wider than the label
  const scale = Math.min(1, W / LABEL_W_MM);

  let body: string;
  let numberCss: string;
  if (layout === 'row') {
    const size = Math.min(pageH - 2 * pad, (W - 3) * 0.5 / (number.length * DIGIT_EM), widthFit);
    numberCss = `.n { flex: none; font-weight: 900; line-height: 1; font-size: ${mm(size)}mm; direction: ltr; }`;
    body = `<div class="n">${escapeHtml(number)}</div><div class="t"><div class="c">${escapeHtml(deviceCode)}</div>${who ? `<div class="w">${escapeHtml(who)}</div>` : ''}${cap ? `<div class="m">${escapeHtml(cap)}</div>` : ''}</div>`;
  } else {
    const extras = (layout === 'full' || layout === 'code' ? 3.2 + 0.8 : 0) + (cap ? 3 + 0.8 : 0) + (who ? 3.4 * 1.1 + 0.8 : 0);
    const wanted = layout === 'number' ? labelNumberSize(number.length, false) * 1.2 * scale : labelNumberSize(number.length, cap.length > 0 || who.length > 0) * scale;
    const size = Math.min(wanted, pageH - 2 * pad - extras, widthFit);
    numberCss = `.n { font-weight: 900; line-height: 1; font-size: ${mm(size)}mm; direction: ltr; }`;
    body = `<div class="n">${escapeHtml(number)}</div>${who ? `<div class="w">${escapeHtml(who)}</div>` : ''}${layout === 'number' ? '' : `<div class="c">${escapeHtml(deviceCode)}</div>`}${cap ? `<div class="m">${escapeHtml(cap)}</div>` : ''}`;
  }
  const flow = layout === 'row'
    ? `flex-direction: row; gap: 1.5mm; direction: ltr;`
    : `flex-direction: column;`;
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeHtml(deviceCode)}</title>
<style>
@page { size: ${mm(W)}mm ${mm(H)}mm; margin: 0; }
html, body { margin: 0; padding: 0; width: ${mm(W)}mm; height: ${mm(pageH)}mm; overflow: hidden; background: #fff; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.l { box-sizing: border-box; width: ${mm(W)}mm; height: ${mm(pageH)}mm; padding: ${pad}mm 1.5mm; overflow: hidden; display: flex; ${flow} align-items: center; justify-content: center; text-align: center; font-family: Arial, Tahoma, sans-serif; break-inside: avoid; page-break-inside: avoid; page-break-after: avoid; }
${numberCss}
.t { min-width: 0; flex: 1; text-align: left; }
.c { margin-top: ${layout === 'row' ? 0 : 0.8}mm; font-size: ${layout === 'row' ? 2.8 : 3.2}mm; font-weight: 700; line-height: 1; letter-spacing: ${layout === 'row' ? 0 : 0.2}mm; direction: ltr; white-space: nowrap; }
.w { margin-top: ${layout === 'row' ? 0.4 : 0.8}mm; max-width: ${mm(layout === 'row' ? W * 0.5 - 2 : W - 3)}mm; font-size: ${layout === 'row' ? 2.8 : 3.4}mm; font-weight: 800; line-height: 1.1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; direction: rtl; unicode-bidi: plaintext; }
.m { margin-top: ${layout === 'row' ? 0.4 : 0.8}mm; max-width: ${mm(layout === 'row' ? W * 0.5 - 2 : W - 3)}mm; font-size: ${layout === 'row' ? 2.6 : 3}mm; font-weight: 700; line-height: 1.1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style></head><body><div class="l">${body}</div></body></html>`;
}

// ---- remembered choices (this PC only): which printer, and whether to print as soon as a device is received ----
const PRINTER_KEY = 'ms.label.printer';
const AUTO_KEY = 'ms.label.auto';
// v2 keys: the size/layout saved by the first version (38 × 25, stacked) is dropped, so the short-sticker default applies
const LAYOUT_KEY = 'ms.label.v2.layout';
const W_KEY = 'ms.label.v2.w';
const H_KEY = 'ms.label.v2.h';
const WHO_KEY = 'ms.label.customer';
const read = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string | null): void => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage unavailable: the choice just is not remembered */ } };

/** The chosen Windows printer name, or null = the default printer. */
export const getLabelPrinter = (): string | null => read(PRINTER_KEY) || null;
export const setLabelPrinter = (name: string | null): void => write(PRINTER_KEY, name || null);
export const getAutoPrintLabel = (): boolean => read(AUTO_KEY) === '1';
export const setAutoPrintLabel = (on: boolean): void => write(AUTO_KEY, on ? '1' : null);

/** The chosen sticker size and layout (this PC only); anything missing or invalid falls back to the default 3.8 × 1.2 cm one-row label. */
export function getLabelOptions(): LabelOptions {
  const num = (k: string): number | undefined => { const v = read(k); return v === null ? undefined : Number(v); };
  return normalizeLabelOptions({ widthMm: num(W_KEY), heightMm: num(H_KEY), layout: (read(LAYOUT_KEY) ?? undefined) as LabelLayout | undefined, showCustomer: read(WHO_KEY) === '1' });
}
export function setLabelOptions(o: Partial<LabelOptions>): void {
  const v = normalizeLabelOptions({ ...getLabelOptions(), ...o });
  write(W_KEY, String(v.widthMm)); write(H_KEY, String(v.heightMm)); write(LAYOUT_KEY, v.layout); write(WHO_KEY, v.showCustomer ? '1' : null);
}

/**
 * Print the sticker. Desktop app: straight to the chosen printer, no dialog. Plain browser (development only): the label opens in a
 * tab and the browser's print dialog appears.
 */
export async function printDeviceLabel(deviceCode: string, caption?: string | null, customer?: string | null): Promise<void> {
  const o = getLabelOptions();
  const html = buildLabelHtml(deviceCode, caption, o, customer);
  if (window.shopShell?.printLabel) { await window.shopShell.printLabel(html, o.widthMm, o.heightMm, getLabelPrinter()); return; }
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const w = window.open(url, '_blank');
  w?.addEventListener('load', () => w.print());
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
