import { BrowserWindow, clipboard, ipcMain, shell, app, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { LicenseError } from '../backend/src/core/license/license';
import type { LicenseService } from '../backend/src/core/license/licenseService';

const SUPPORT_WHATSAPP = '201145194588';   // wa.me format (Egypt: 20 + number without the leading 0)
const SUPPORT_PHONE = '01145194588';

/**
 * Activation window, shown BEFORE the database is opened. Resolves true once a valid license for this PC was saved,
 * false if the person closed the window without activating (the caller then quits).
 * The page can only: read the device code, copy it, open WhatsApp to the support number (URL built here), and submit a code.
 */
export function runActivation(license: LicenseService, title: string): Promise<boolean> {
  return new Promise((resolve) => {
    let finished = false;
    const win = new BrowserWindow({
      width: 560, height: 720, resizable: false, show: false, title: `${title} — التفعيل`,
      backgroundColor: '#f4f6fb', autoHideMenuBar: true, icon: path.join(app.getAppPath(), 'assets', 'icon.png'),
      webPreferences: {
        preload: path.join(__dirname, 'activation-preload.cjs'),
        contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, devTools: true, spellcheck: false,
      },
    });
    win.setMenu(null);
    // --- TEMPORARY DIAGNOSTIC BUILD: forces devtools open + logs load/console errors to app.log ---
    win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
      try { require('node:fs').appendFileSync(require('node:path').join(app.getPath('userData'), 'app.log'), `${new Date().toISOString()} RENDERER-CONSOLE[${level}] ${message} (${sourceId}:${line})\n`); } catch { /* ignore */ }
    });
    win.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL) => {
      try { require('node:fs').appendFileSync(require('node:path').join(app.getPath('userData'), 'app.log'), `${new Date().toISOString()} DID-FAIL-LOAD code=${errorCode} desc=${errorDescription} url=${validatedURL}\n`); } catch { /* ignore */ }
    });
    win.webContents.on('preload-error', (_e, preloadPath, error) => {
      try { require('node:fs').appendFileSync(require('node:path').join(app.getPath('userData'), 'app.log'), `${new Date().toISOString()} PRELOAD-ERROR path=${preloadPath} error=${error?.stack || error}\n`); } catch { /* ignore */ }
    });
    win.once('ready-to-show', () => win.webContents.openDevTools({ mode: 'detach' }));
    // --- END TEMPORARY DIAGNOSTIC BUILD ---
    const mine = (e: IpcMainEvent | IpcMainInvokeEvent): boolean => e.sender === win.webContents;

    const onInfo = (e: IpcMainEvent): void => {
      const s = license.status();
      e.returnValue = mine(e) ? { deviceId: license.deviceId, state: s.state, message: s.message, phone: SUPPORT_PHONE } : null;
    };
    const onCopy = (e: IpcMainEvent): void => { if (mine(e)) clipboard.writeText(license.deviceId); };
    const onWhatsapp = (e: IpcMainEvent): void => {
      if (!mine(e)) return;
      const text = `السلام عليكم، أرغب في تفعيل برنامج ${title}.\nكود الجهاز: ${license.deviceId}`;
      void shell.openExternal(`https://wa.me/${SUPPORT_WHATSAPP}?text=${encodeURIComponent(text)}`);
    };
    const onActivate = (e: IpcMainInvokeEvent, code: unknown): { ok: boolean; message: string } => {
      if (!mine(e)) return { ok: false, message: 'مرفوض' };
      try {
        license.activate(String(code ?? ''));
        setTimeout(() => finish(true), 1400);                         // let the person read the success message
        return { ok: true, message: 'تم التفعيل بنجاح. جارٍ فتح البرنامج…' };
      } catch (err) {
        return { ok: false, message: err instanceof LicenseError ? err.message : 'تعذّر التفعيل، حاول مرة أخرى.' };
      }
    };

    const finish = (result: boolean): void => {
      if (finished) return;
      finished = true;
      ipcMain.removeListener('license:info', onInfo);
      ipcMain.removeListener('license:copy', onCopy);
      ipcMain.removeListener('license:whatsapp', onWhatsapp);
      ipcMain.removeHandler('license:activate');
      if (!win.isDestroyed()) win.destroy();
      resolve(result);
    };

    ipcMain.on('license:info', onInfo);
    ipcMain.on('license:copy', onCopy);
    ipcMain.on('license:whatsapp', onWhatsapp);
    ipcMain.handle('license:activate', onActivate);

    win.on('closed', () => finish(false));
    win.once('ready-to-show', () => win.show());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    // NOTE: do NOT use win.loadFile() here. package.json turns the fuse grantFileProtocolExtraPrivileges OFF, and with it off
    // Chromium refuses file:// pages inside app.asar -> the window shows chrome-error://chromewebdata (blank white page).
    // The main window avoids this by using the app:// protocol; for this tiny static page a data: URL is enough
    // (fs in the main process can read inside the asar). Programmatic loadURL does not trigger 'will-navigate'.
    const html = require('node:fs').readFileSync(path.join(__dirname, 'activation.html'), 'utf8') as string;
    void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  });
}
