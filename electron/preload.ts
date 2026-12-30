/** Sandboxed preload: hands the renderer the per-launch API address + session token (window.shopRuntime). */
import { contextBridge, ipcRenderer } from 'electron';

const runtime = ipcRenderer.sendSync('shop:runtime') as { apiBaseUrl: string; apiToken: string } | null;
if (runtime) contextBridge.exposeInMainWorld('shopRuntime', runtime);

/** The only things the page may ask the system to do: open a WhatsApp chat, or the owner's website (the main process builds both links itself). */
contextBridge.exposeInMainWorld('shopShell', {
  openWhatsApp: (phone: string, text: string): Promise<'app' | 'web'> => ipcRenderer.invoke('shop:whatsapp', phone, text) as Promise<'app' | 'web'>,
  openWebsite: (): Promise<void> => ipcRenderer.invoke('shop:website') as Promise<void>,
  /** Newer version published on the store? (null = up to date or offline). `openUpdate` opens its download in the browser. */
  checkForUpdate: (): Promise<{ version: string; notes: string; publishedAt: string | null } | null> => ipcRenderer.invoke('shop:update-check') as Promise<{ version: string; notes: string; publishedAt: string | null } | null>,
  openUpdate: (): Promise<void> => ipcRenderer.invoke('shop:update-open') as Promise<void>,
  /** Downloads (in the background) and checks the newer installer. Resolves false (nothing changed) when it could not. */
  downloadUpdate: (): Promise<boolean> => ipcRenderer.invoke('shop:update-download') as Promise<boolean>,
  /** True when a newer installer was already downloaded (maybe in an earlier run) and is waiting to be installed. */
  isUpdateReady: (): Promise<boolean> => ipcRenderer.invoke('shop:update-ready') as Promise<boolean>,
  /** Runs the downloaded installer silently and restarts into the new version (only after `downloadUpdate` succeeded). */
  applyUpdate: (): Promise<boolean> => ipcRenderer.invoke('shop:update-apply') as Promise<boolean>,
  /** Download progress (0-100) while `downloadUpdate` runs; returns the function that stops listening. */
  onUpdateProgress: (cb: (pct: number) => void): (() => void) => {
    const h = (_e: unknown, pct: unknown): void => { if (typeof pct === 'number') cb(pct); };
    ipcRenderer.on('shop:update-progress', h);
    return () => { ipcRenderer.removeListener('shop:update-progress', h); };
  },
  /** Taskbar badge (red number) + an optional Windows notification for the sidebar alerts; the main process validates everything. */
  setAttention: (state: { count: number; badge: string | null; notify: { title: string; body: string; silent: boolean } | null }): Promise<void> => ipcRenderer.invoke('shop:attention', state) as Promise<void>,
  /** One plain line in the program's own log. The renderer has no file of its own, and a request that never reached the
   *  local service leaves no server-side line at all — so the window reports it here and the log can name the reason. */
  logProblem: (message: string): Promise<void> => ipcRenderer.invoke('shop:client-log', message) as Promise<void>,
  /** Plain text currently on the clipboard (for the paste button). */
  readClipboardText: (): Promise<string> => ipcRenderer.invoke('shop:clipboard-read') as Promise<string>,
  /** Report page → PDF. `saveReportPdf` asks where to save (null = cancelled); `sendReportWhatsApp` saves it in Documents and opens WhatsApp (number optional). */
  saveReportPdf: (html: string, name: string): Promise<string | null> => ipcRenderer.invoke('shop:report-save', html, name) as Promise<string | null>,
  /** Device sticker: installed printers, and print one label (HTML + size in mm) on a printer (null = the default one). */
  listLabelPrinters: (): Promise<{ name: string; displayName: string; isDefault: boolean }[]> => ipcRenderer.invoke('shop:label-printers') as Promise<{ name: string; displayName: string; isDefault: boolean }[]>,
  printLabel: (html: string, widthMm: number, heightMm: number, printer: string | null): Promise<void> => ipcRenderer.invoke('shop:label-print', html, widthMm, heightMm, printer) as Promise<void>,
  sendReportWhatsApp: (html: string, name: string, phone: string | null, text: string): Promise<{ path: string; copied: boolean; channel: 'app' | 'web' }> =>
    ipcRenderer.invoke('shop:report-whatsapp', html, name, phone, text) as Promise<{ path: string; copied: boolean; channel: 'app' | 'web' }>,
});
