/** Which new-item form opens (F4 and the buttons): the step-by-step wizard (default) or the classic single form. Remembered on this PC. Editing an item always uses the classic form. */
export type ItemMode = 'wizard' | 'classic';
const KEY = 'fixmanager.itemMode';
export function getItemMode(): ItemMode {
  try { return localStorage.getItem(KEY) === 'classic' ? 'classic' : 'wizard'; } catch { return 'wizard'; }
}
export function setItemMode(m: ItemMode): void {
  try { localStorage.setItem(KEY, m); } catch { /* storage unavailable: the choice just is not remembered */ }
}
