/** What the main process reports when a newer version is published on the store (see electron/update-check.ts). */
export type AppUpdate = { version: string; notes: string; publishedAt: string | null };

const SEEN_KEY = 'update.seenVersion';

/** The version whose popup was already shown (so the popup appears once per new version; the sidebar button stays until the app is updated). */
export function seenUpdate(): string | null {
  try { return window.localStorage.getItem(SEEN_KEY); } catch { return null; }
}
export function markUpdateSeen(version: string): void {
  try { window.localStorage.setItem(SEEN_KEY, version); } catch { /* storage unavailable: the popup may show again next launch */ }
}

/** Release text → short plain lines for the "what's new" list: bullets and light markdown stripped, headings dropped, capped. */
const INTERNAL = /sync2|trial|debug|bootstrap|firestore|firebase|queue|listener|supervisor|reconcile|protocol|versionCode|تجريبي|داخلي|طابور|مستمع|بروتوكول/i;
export function parseNotes(body: string, max = 5): string[] {
  return body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'))
    .map((l) => l.replace(/^[-*•+]\s+/, '').replace(/^\d+[.)]\s+/, '').replace(/\*\*|__|`/g, '').trim())
    .filter((l) => l !== '' && /[\u0600-\u06FF]/.test(l) && !INTERNAL.test(l))
    .slice(0, max);
}

/** The sidebar (alerts panel) asks the dialog to open without sharing state: a tiny window event keeps the two pieces independent. */
const OPEN_EVENT = 'app-update:open';
export const openUpdateDialog = (): void => { window.dispatchEvent(new Event(OPEN_EVENT)); };
export const onOpenUpdateDialog = (cb: () => void): (() => void) => {
  window.addEventListener(OPEN_EVENT, cb);
  return () => window.removeEventListener(OPEN_EVENT, cb);
};

/**
 * The installer download lives here (not inside the dialog) so closing the popup never stops it: the sidebar notice shows the progress,
 * and when it is done the popup opens again asking to install now or later. idle -> downloading -> ready.
 */
export type UpdateState = { phase: 'idle' | 'downloading' | 'ready'; pct: number };
const IDLE: UpdateState = { phase: 'idle', pct: 0 };
let state: UpdateState = IDLE;
const subs = new Set<() => void>();
const setState = (s: UpdateState): void => { state = s; subs.forEach((f) => f()); };
export const subscribeUpdateState = (cb: () => void): (() => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
export const getUpdateState = (): UpdateState => state;

/** Starts the background download; `fallback` (browser download) runs when the app cannot do it itself or it failed. */
export async function startUpdateDownload(fallback: () => void): Promise<void> {
  const shell = window.shopShell;
  if (state.phase !== 'idle') return;
  if (!shell?.downloadUpdate) { fallback(); return; }
  setState({ phase: 'downloading', pct: 0 });
  const stop = shell.onUpdateProgress?.((pct) => setState({ phase: 'downloading', pct }));
  try {
    if (await shell.downloadUpdate()) setState({ phase: 'ready', pct: 100 });
    else { setState(IDLE); fallback(); }
  } catch { setState(IDLE); fallback(); }
  finally { stop?.(); }
}
/** Installs the downloaded update: the app closes, installs silently and opens again by itself. */
export const applyUpdate = (): void => { void window.shopShell?.applyUpdate?.(); };
/** An earlier run already downloaded this update and it is waiting: show «ready to install» without downloading again (no popup, just the sidebar notice). */
export async function restoreReadyUpdate(): Promise<void> {
  try { if (state.phase === 'idle' && (await window.shopShell?.isUpdateReady?.())) setState({ phase: 'ready', pct: 100 }); } catch { /* not ready */ }
}
