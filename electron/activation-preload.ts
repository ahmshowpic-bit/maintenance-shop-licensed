/** Sandboxed preload of the activation window only: a tiny, fixed surface (no generic IPC, no URLs from the page). */
import { contextBridge, ipcRenderer } from 'electron';

interface ActivationInfo { deviceId: string; hardwareId: string | null; state: string; message: string; phone: string }
const info = ipcRenderer.sendSync('license:info') as ActivationInfo | null;

contextBridge.exposeInMainWorld('activation', {
  info,
  activate: (code: string) => ipcRenderer.invoke('license:activate', code) as Promise<{ ok: boolean; message: string }>,
  pasteFromClipboard: () => ipcRenderer.invoke('license:paste') as Promise<string>,
  copyDeviceId: () => ipcRenderer.send('license:copy'),
  requestViaWhatsapp: () => ipcRenderer.send('license:whatsapp'),
});
