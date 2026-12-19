import { BrowserWindow, Menu, clipboard, ipcMain, shell, app, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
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
      width: 560, height: 760, resizable: false, show: false, title: `${title} — التفعيل`,
      backgroundColor: '#f4f6fb', autoHideMenuBar: true, icon: path.join(app.getAppPath(), 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
      webPreferences: {
        preload: path.join(__dirname, 'activation-preload.cjs'),
        contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, devTools: !app.isPackaged, spellcheck: false,
      },
    });
    win.setMenu(null);
    const mine = (e: IpcMainEvent | IpcMainInvokeEvent): boolean => e.sender === win.webContents;

    const onInfo = (e: IpcMainEvent): void => {
      const s = license.status();
      e.returnValue = mine(e) ? { deviceId: license.deviceId, hardwareId: license.hardwareId, state: s.state, message: s.message, phone: SUPPORT_PHONE } : null;
    };
    const codesText = (): string => `كود الجهاز: ${license.deviceId}` + (license.hardwareId ? `\nكود مكوّنات الجهاز: ${license.hardwareId}` : '');
    const onCopy = (e: IpcMainEvent): void => { if (mine(e)) clipboard.writeText(codesText()); };
    const onWhatsapp = (e: IpcMainEvent): void => {
      if (!mine(e)) return;
      const text = `السلام عليكم، أرغب في تفعيل برنامج ${title}.\n${codesText()}`;
      void shell.openExternal(`https://wa.me/${SUPPORT_WHATSAPP}?text=${encodeURIComponent(text)}`);
    };
    // Paste button: the page cannot read the clipboard itself (sandbox), so the main process hands it the text.
    const onPaste = async (e: IpcMainInvokeEvent): Promise<string> => (mine(e) ? String(await clipboard.readText()).slice(0, 4000) : '');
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
      ipcMain.removeHandler('license:paste');
      if (!win.isDestroyed()) win.destroy();
      resolve(result);
    };

    ipcMain.on('license:info', onInfo);
    ipcMain.on('license:copy', onCopy);
    ipcMain.on('license:whatsapp', onWhatsapp);
    ipcMain.handle('license:activate', onActivate);
    ipcMain.handle('license:paste', onPaste);

    win.on('closed', () => finish(false));
    win.once('ready-to-show', () => win.show());
    // setMenu(null) removes the Edit menu, and Ctrl+V / Ctrl+C / Ctrl+X / Ctrl+A only work through that menu in Electron.
    // So handle them here. Using input.code (physical key) makes them work on an Arabic keyboard layout too.
    win.webContents.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown') return;
      const mod = input.control || input.meta;
      const wc = win.webContents;
      if ((mod && input.code === 'KeyV') || (input.shift && input.code === 'Insert')) { e.preventDefault(); wc.paste(); }
      else if (mod && input.code === 'KeyC') { e.preventDefault(); wc.copy(); }
      else if (mod && input.code === 'KeyX') { e.preventDefault(); wc.cut(); }
      else if (mod && input.code === 'KeyA') { e.preventDefault(); wc.selectAll(); }
    });
    // Right-click menu (paste / copy / cut / select all) for people who prefer the mouse.
    win.webContents.on('context-menu', (_e, params) => {
      if (!params.isEditable && !params.selectionText) return;
      const items: Electron.MenuItemConstructorOptions[] = params.isEditable
        ? [{ role: 'cut', label: 'قص' }, { role: 'copy', label: 'نسخ' }, { role: 'paste', label: 'لصق' }, { type: 'separator' }, { role: 'selectAll', label: 'تحديد الكل' }]
        : [{ role: 'copy', label: 'نسخ' }];
      Menu.buildFromTemplate(items).popup({ window: win });
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    // NOTE: do NOT use win.loadFile() here. package.json turns the fuse grantFileProtocolExtraPrivileges OFF, and with it off
    // Chromium refuses file:// pages inside app.asar -> the window shows chrome-error://chromewebdata (blank white page).
    // The main window avoids this by using the app:// protocol; for this tiny static page a data: URL is enough
    // (fs in the main process can read inside the asar). Programmatic loadURL does not trigger 'will-navigate'.
    const html = fs.readFileSync(path.join(__dirname, 'activation.html'), 'utf8');
    void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  });
}
