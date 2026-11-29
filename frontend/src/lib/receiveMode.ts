/** Which receive-device form opens (F3 and the buttons): the step-by-step wizard (default) or the classic single form. Remembered on this PC. */
export type ReceiveMode = 'wizard' | 'classic';
const KEY = 'fixmanager.receiveMode';
export function getReceiveMode(): ReceiveMode {
  try { return localStorage.getItem(KEY) === 'classic' ? 'classic' : 'wizard'; } catch { return 'wizard'; }
}
export function setReceiveMode(m: ReceiveMode): void {
  try { localStorage.setItem(KEY, m); } catch { /* storage unavailable: the choice just is not remembered */ }
}
