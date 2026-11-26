import { parseDeviceNumber } from './deviceCode';

/**
 * The device sticker: a small thermal label (3.8 × 2.5 cm) with the device number BIG, so it can be read from a distance and typed
 * into F6 to find the device. «DV-0025» is printed as «25» (the same number the owner types), with the full code under it and an
 * optional short line (the model). Pure functions + a tiny preferences store; the desktop app prints it silently (electron/label-print.ts).
 */
export const LABEL_W_MM = 38;
export const LABEL_H_MM = 25;

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

/** Font size (mm) of the big number: fewer digits → bigger, so the label is always filled but never overflows its 38 mm width. */
export function labelNumberSize(digits: number, hasCaption: boolean): number {
  const base = digits <= 2 ? 13 : digits === 3 ? 11.5 : digits === 4 ? 9.5 : digits === 5 ? 7.8 : 6.4;
  return hasCaption ? Math.max(6, base - 1.5) : base;
}

/** One self-contained HTML page holding exactly one label. */
export function buildLabelHtml(deviceCode: string, caption?: string | null): string {
  const number = String(parseDeviceNumber(deviceCode)?.number ?? deviceCode);
  const cap = (caption ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const size = labelNumberSize(number.length, cap.length > 0);
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeHtml(deviceCode)}</title>
<style>
@page { size: ${LABEL_W_MM}mm ${LABEL_H_MM}mm; margin: 0; }
html, body { margin: 0; padding: 0; width: ${LABEL_W_MM}mm; height: ${LABEL_H_MM}mm; overflow: hidden; background: #fff; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.l { box-sizing: border-box; width: ${LABEL_W_MM}mm; height: ${LABEL_H_MM}mm; padding: 1mm 1.5mm; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; font-family: Arial, Tahoma, sans-serif; }
.n { font-weight: 900; line-height: 1; font-size: ${size}mm; direction: ltr; }
.c { margin-top: 0.8mm; font-size: 3.2mm; font-weight: 700; line-height: 1; letter-spacing: 0.2mm; direction: ltr; }
.m { margin-top: 0.8mm; max-width: ${LABEL_W_MM - 3}mm; font-size: 3mm; font-weight: 700; line-height: 1.1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style></head><body><div class="l"><div class="n">${escapeHtml(number)}</div><div class="c">${escapeHtml(deviceCode)}</div>${cap ? `<div class="m">${escapeHtml(cap)}</div>` : ''}</div></body></html>`;
}

// ---- remembered choices (this PC only): which printer, and whether to print as soon as a device is received ----
const PRINTER_KEY = 'ms.label.printer';
const AUTO_KEY = 'ms.label.auto';
const read = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string | null): void => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage unavailable: the choice just is not remembered */ } };

/** The chosen Windows printer name, or null = the default printer. */
export const getLabelPrinter = (): string | null => read(PRINTER_KEY) || null;
export const setLabelPrinter = (name: string | null): void => write(PRINTER_KEY, name || null);
export const getAutoPrintLabel = (): boolean => read(AUTO_KEY) === '1';
export const setAutoPrintLabel = (on: boolean): void => write(AUTO_KEY, on ? '1' : null);

/**
 * Print the sticker. Desktop app: straight to the chosen printer, no dialog. Plain browser (development only): the label opens in a
 * tab and the browser's print dialog appears.
 */
export async function printDeviceLabel(deviceCode: string, caption?: string | null): Promise<void> {
  const html = buildLabelHtml(deviceCode, caption);
  if (window.shopShell?.printLabel) { await window.shopShell.printLabel(html, LABEL_W_MM, LABEL_H_MM, getLabelPrinter()); return; }
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const w = window.open(url, '_blank');
  w?.addEventListener('load', () => w.print());
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
