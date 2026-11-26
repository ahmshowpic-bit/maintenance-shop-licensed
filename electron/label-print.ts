/**
 * Device sticker → thermal label printer. The page hands us ONE self-contained HTML label (see frontend/src/lib/deviceLabel.ts);
 * we print it from a hidden, sandboxed window (no preload, no network, CSP forbids everything but inline styles) at the exact
 * label size, straight to the chosen printer without a dialog. System fonts only: the label holds digits and a short Latin/Arabic line.
 */
import { app, BrowserWindow } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_LABEL_HTML = 100_000;
export interface LabelPrinter { name: string; displayName: string; isDefault: boolean }

/** Label size in mm: a thermal sticker roll is never smaller than 10 mm nor wider than 200 mm. */
export function validLabelSize(w: unknown, h: unknown): { w: number; h: number } {
  if (typeof w !== 'number' || typeof h !== 'number' || !Number.isFinite(w) || !Number.isFinite(h) || w < 10 || h < 10 || w > 200 || h > 200) throw new Error('مقاس الملصق غير صالح');
  return { w, h };
}

/** Prints the label. `printer` is the Windows printer name (null = the default printer). Resolves when the spooler accepted it. */
export async function printLabelHtml(html: string, sizeMm: { w: number; h: number }, printer: string | null): Promise<void> {
  const tmp = path.join(app.getPath('temp'), `ms-label-${crypto.randomBytes(6).toString('hex')}.html`);
  const win = new BrowserWindow({
    show: false, width: 400, height: 300,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, partition: `label-${crypto.randomBytes(4).toString('hex')}` },
  });
  try {
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await fs.promises.writeFile(tmp, html, 'utf8');
    await win.loadFile(tmp);
    await new Promise<void>((resolve, reject) => {
      win.webContents.print({
        silent: true, printBackground: true, color: false, deviceName: printer ?? undefined, copies: 1, landscape: false,
        pageRanges: [{ from: 0, to: 0 }],   // ONE page only: whatever the driver does with the size, a second sticker is never printed
        margins: { marginType: 'none' },
        pageSize: { width: Math.round(sizeMm.w * 1000), height: Math.round(sizeMm.h * 1000) },   // microns
      }, (ok, reason) => (ok ? resolve() : reject(new Error(reason && reason !== 'failed' ? `تعذّرت الطباعة: ${reason}` : 'تعذّرت الطباعة، تأكد إن الطابعة شغالة ومتوصلة'))));
    });
  } finally {
    if (!win.isDestroyed()) win.destroy();
    void fs.promises.rm(tmp, { force: true });
  }
}
