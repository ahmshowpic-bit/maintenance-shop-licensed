"use strict";

// electron/preload.ts
var import_electron = require("electron");
var runtime = import_electron.ipcRenderer.sendSync("shop:runtime");
if (runtime) import_electron.contextBridge.exposeInMainWorld("shopRuntime", runtime);
import_electron.contextBridge.exposeInMainWorld("shopShell", {
  openWhatsApp: (phone, text) => import_electron.ipcRenderer.invoke("shop:whatsapp", phone, text),
  openWebsite: () => import_electron.ipcRenderer.invoke("shop:website"),
  /** Newer version published on the store? (null = up to date or offline). `openUpdate` opens its download in the browser. */
  checkForUpdate: () => import_electron.ipcRenderer.invoke("shop:update-check"),
  openUpdate: () => import_electron.ipcRenderer.invoke("shop:update-open"),
  /** Downloads (in the background) and checks the newer installer. Resolves false (nothing changed) when it could not. */
  downloadUpdate: () => import_electron.ipcRenderer.invoke("shop:update-download"),
  /** True when a newer installer was already downloaded (maybe in an earlier run) and is waiting to be installed. */
  isUpdateReady: () => import_electron.ipcRenderer.invoke("shop:update-ready"),
  /** Runs the downloaded installer silently and restarts into the new version (only after `downloadUpdate` succeeded). */
  applyUpdate: () => import_electron.ipcRenderer.invoke("shop:update-apply"),
  /** Download progress (0-100) while `downloadUpdate` runs; returns the function that stops listening. */
  onUpdateProgress: (cb) => {
    const h = (_e, pct) => {
      if (typeof pct === "number") cb(pct);
    };
    import_electron.ipcRenderer.on("shop:update-progress", h);
    return () => {
      import_electron.ipcRenderer.removeListener("shop:update-progress", h);
    };
  },
  /** Taskbar badge (red number) + an optional Windows notification for the sidebar alerts; the main process validates everything. */
  setAttention: (state) => import_electron.ipcRenderer.invoke("shop:attention", state),
  /** Plain text currently on the clipboard (for the paste button). */
  readClipboardText: () => import_electron.ipcRenderer.invoke("shop:clipboard-read"),
  /** Report page → PDF. `saveReportPdf` asks where to save (null = cancelled); `sendReportWhatsApp` saves it in Documents and opens WhatsApp (number optional). */
  saveReportPdf: (html, name) => import_electron.ipcRenderer.invoke("shop:report-save", html, name),
  /** Device sticker: installed printers, and print one label (HTML + size in mm) on a printer (null = the default one). */
  listLabelPrinters: () => import_electron.ipcRenderer.invoke("shop:label-printers"),
  printLabel: (html, widthMm, heightMm, printer) => import_electron.ipcRenderer.invoke("shop:label-print", html, widthMm, heightMm, printer),
  sendReportWhatsApp: (html, name, phone, text) => import_electron.ipcRenderer.invoke("shop:report-whatsapp", html, name, phone, text)
});
