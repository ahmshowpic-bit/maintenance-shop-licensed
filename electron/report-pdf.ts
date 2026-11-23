/**
 * Report → PDF, and the small helpers around sending it. The page hands us ONE self-contained HTML document (see
 * frontend/src/modules/reports/lib/reportHtml.ts); we print it from a hidden, sandboxed window that has no preload, no network and
 * a CSP that forbids everything but inline styles and data: fonts. The bundled Cairo font is inlined here so the PDF looks the same
 * on every PC (the page's own fonts are not reachable from that window).
 */
import { app, BrowserWindow } from 'electron';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const FONT_MARKER = '/*FONT_FACES*/';
export const MAX_REPORT_HTML = 3_000_000;

const ARABIC_RANGE = 'U+0600-06FF,U+0750-077F,U+08A0-08FF,U+FB50-FDFF,U+FE70-FEFF,U+200C-200F';
const LATIN_RANGE = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215';

let fontCss: string | null = null;
/** @font-face rules with the Cairo font files of the built UI embedded as data: URLs ('' when they cannot be found: system fonts are used). */
function reportFontCss(): string {
  if (fontCss !== null) return fontCss;
  fontCss = '';
  try {
    const dir = path.join(app.getAppPath(), 'frontend', 'dist', 'assets');
    const files = fs.readdirSync(dir);
    const face = (subset: 'arabic' | 'latin', range: string): string => {
      const f = files.find((n) => new RegExp(`^cairo-${subset}-wght-normal.*\\.woff2$`).test(n));
      if (!f) return '';
      const b64 = fs.readFileSync(path.join(dir, f)).toString('base64');
      return `@font-face{font-family:'ShopCairo';font-weight:200 1000;font-style:normal;src:url(data:font/woff2;base64,${b64}) format('woff2');unicode-range:${range};}`;
    };
    fontCss = face('arabic', ARABIC_RANGE) + face('latin', LATIN_RANGE);
  } catch { /* system fonts */ }
  return fontCss;
}

/** A4 PDF of the report page, with "page n / total" at the bottom. */
export async function renderReportPdf(html: string): Promise<Buffer> {
  const tmp = path.join(app.getPath('temp'), `ms-report-${crypto.randomBytes(6).toString('hex')}.html`);
  const win = new BrowserWindow({
    show: false, width: 900, height: 1200,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, partition: `report-${crypto.randomBytes(4).toString('hex')}` },
  });
  try {
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await fs.promises.writeFile(tmp, html.replace(FONT_MARKER, () => reportFontCss()), 'utf8');
    await win.loadFile(tmp);
    // the embedded fonts decode a moment after the load event: wait for them (the page itself has no scripts, its CSP forbids them)
    try { await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)'); } catch { await new Promise((r) => setTimeout(r, 400)); }
    return await win.webContents.printToPDF({
      pageSize: 'A4', printBackground: true, margins: { top: 0, bottom: 0.45, left: 0, right: 0 },
      displayHeaderFooter: true, headerTemplate: '<span></span>',
      footerTemplate: '<div style="width:100%;text-align:center;font-size:9px;color:#8a93a6;font-family:Tahoma,sans-serif;direction:ltr"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
  } finally {
    if (!win.isDestroyed()) win.destroy();
    void fs.promises.rm(tmp, { force: true });
  }
}

/** A file name Windows accepts (no \ / : * ? " < > |, no trailing dots/spaces), at most 120 characters. */
export function safeFileName(name: string, fallback: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120);
  return cleaned || fallback;
}

/** Where reports sent to WhatsApp are kept: Documents\تقارير المتخصص. */
export function reportsDir(): string {
  const dir = path.join(app.getPath('documents'), 'تقارير FixManager');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** `name.pdf`, or `name (2).pdf`… when it exists: a report is never overwritten. */
export function uniquePath(dir: string, name: string): string {
  let n = 1, file = path.join(dir, `${name}.pdf`);
  while (fs.existsSync(file) && n < 1000) { n += 1; file = path.join(dir, `${name} (${n}).pdf`); }
  return file;
}

/**
 * Put the FILE (not its text) on the Windows clipboard, so Ctrl+V in the WhatsApp chat attaches it. Windows only, best effort:
 * resolves false on any problem and the caller shows the file in its folder instead. The path travels in an environment variable
 * (never inside the command text), so no file name can ever become part of a command.
 */
export function copyFileToClipboard(file: string): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', 'Set-Clipboard -LiteralPath $env:MS_REPORT_FILE'],
      { env: { ...process.env, MS_REPORT_FILE: file }, timeout: 8000, windowsHide: true }, (err) => resolve(!err));
  });
}
