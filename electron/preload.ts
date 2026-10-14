/** Sandboxed preload: hands the renderer the per-launch API address + session token (window.shopRuntime). */
import { contextBridge, ipcRenderer } from 'electron';

const runtime = ipcRenderer.sendSync('shop:runtime') as { apiBaseUrl: string; apiToken: string } | null;
if (runtime) contextBridge.exposeInMainWorld('shopRuntime', runtime);
