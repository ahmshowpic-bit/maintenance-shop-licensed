/** Which "new customer" / "new supplier" form opens: the step-by-step wizard (default) or the classic single form. Remembered on this PC. Editing always uses the classic form. */
export type PartyKind = 'customer' | 'supplier';
export type PartyMode = 'wizard' | 'classic';
const key = (k: PartyKind): string => `fixmanager.${k}Mode`;
export function getPartyMode(k: PartyKind): PartyMode {
  try { return localStorage.getItem(key(k)) === 'classic' ? 'classic' : 'wizard'; } catch { return 'wizard'; }
}
export function setPartyMode(k: PartyKind, m: PartyMode): void {
  try { localStorage.setItem(key(k), m); } catch { /* storage unavailable: the choice just is not remembered */ }
}
