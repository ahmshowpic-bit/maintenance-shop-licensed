"use strict";

// electron/activation-preload.ts
var import_electron = require("electron");
var info = import_electron.ipcRenderer.sendSync("license:info");
import_electron.contextBridge.exposeInMainWorld("activation", {
  info,
  activate: (code) => import_electron.ipcRenderer.invoke("license:activate", code),
  pasteFromClipboard: () => import_electron.ipcRenderer.invoke("license:paste"),
  copyDeviceId: () => import_electron.ipcRenderer.send("license:copy"),
  requestViaWhatsapp: () => import_electron.ipcRenderer.send("license:whatsapp")
});
