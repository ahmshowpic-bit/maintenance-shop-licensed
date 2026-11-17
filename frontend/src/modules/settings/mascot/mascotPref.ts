const KEY = 'lock-mascot';

/** Per-computer switch for the lock-screen robot (on by default). */
export function readMascotPref(): boolean {
  try { return window.localStorage.getItem(KEY) !== '0'; } catch { return true; }
}
export function writeMascotPref(on: boolean): void {
  try { window.localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* storage blocked: keep the default */ }
}
