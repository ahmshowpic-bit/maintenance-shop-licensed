/**
 * Keyboard rules shared by every step-by-step wizard (receive device, new item, and the ones to come).
 *  - Enter = «التالي» (validation is the wizard's own next(), exactly like the button); on the last step Enter = save.
 *  - Ctrl+Enter = save on the last step (kept from before); on earlier steps it is swallowed so it can never save early.
 *  - Ctrl+S behaves exactly like Ctrl+Enter (save on the last step, swallowed before it).
 *  - Enter keeps its own job on a multi-line box, a button / chip / link / checkbox / radio, an element that marks itself
 *    data-wizard-enter="own" (e.g. the box that adds a model), and while an IME is composing text.
 *  - A held-down Enter (auto-repeat) never moves or saves.
 */
export type WizardKeyAction = 'next' | 'save' | 'swallow' | 'none';

export interface KeyInfo { key: string; code?: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean; isComposing?: boolean; keyCode?: number; repeat?: boolean }
export interface TargetInfo { tagName?: string; type?: string; role?: string | null; isContentEditable?: boolean; own?: boolean }

/** Plain description of a DOM element for wizardKeyAction (kept separate so the rules can be unit-tested without a DOM). */
export function targetInfo(el: EventTarget | null): TargetInfo {
  const h = el as HTMLElement | null;
  if (!h || typeof h.tagName !== 'string') return {};
  return { tagName: h.tagName, type: (h as HTMLInputElement).type, role: h.getAttribute('role'), isContentEditable: h.isContentEditable === true, own: h.dataset?.wizardEnter === 'own' };
}

const OWN_ENTER_TAGS = new Set(['TEXTAREA', 'BUTTON', 'A', 'SUMMARY']);
const OWN_ENTER_INPUT_TYPES = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image']);
const OWN_ENTER_ROLES = new Set(['button', 'radio', 'checkbox', 'option', 'tab', 'menuitem', 'switch', 'link', 'combobox', 'listbox']);

const isEnter = (e: KeyInfo): boolean => e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter';

/** Ctrl+S (physical key, so it works on an Arabic layout too): save. Not with Shift/Alt. */
export const isCtrlS = (e: KeyInfo): boolean => e.code === 'KeyS' && !!(e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey;

export function wizardKeyAction(e: KeyInfo, t: TargetInfo, last: boolean): WizardKeyAction {
  if (isCtrlS(e)) return last && !e.repeat ? 'save' : 'swallow';                 // Ctrl+S = Ctrl+Enter: saves on the last step only; never the browser's "save page"
  if (!isEnter(e)) return 'none';
  if (e.isComposing || e.keyCode === 229) return 'none';                        // an IME is still composing: that Enter confirms the text
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) return last && !e.repeat ? 'save' : 'swallow';
  if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return 'none';
  const tag = (t.tagName ?? '').toUpperCase();
  if (OWN_ENTER_TAGS.has(tag) || t.isContentEditable || t.own) return 'none';
  if (tag === 'INPUT' && OWN_ENTER_INPUT_TYPES.has((t.type ?? '').toLowerCase())) return 'none';
  if (t.role && OWN_ENTER_ROLES.has(t.role.toLowerCase())) return 'none';
  if (e.repeat) return 'swallow';
  return last ? 'save' : 'next';
}
