/** Sandboxed preload: hands the renderer the per-launch API address + session token (window.shopRuntime). */
import { contextBridge, ipcRenderer } from 'electron';

const runtime = ipcRenderer.sendSync('shop:runtime') as { apiBaseUrl: string; apiToken: string } | null;
if (runtime) contextBridge.exposeInMainWorld('shopRuntime', runtime);

/** The only things the page may ask the system to do: open a WhatsApp chat, or the owner's website (the main process builds both links itself). */
contextBridge.exposeInMainWorld('shopShell', {
  openWhatsApp: (phone: string, text: string): Promise<'app' | 'web'> => ipcRenderer.invoke('shop:whatsapp', phone, text) as Promise<'app' | 'web'>,
  openWebsite: (): Promise<void> => ipcRenderer.invoke('shop:website') as Promise<void>,
});
