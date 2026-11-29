/**
 * Keyboard rules shared by every step-by-step wizard (receive device, new item, and the ones to come).
 *  - Enter = «التالي» (validation is the wizard's own next(), exactly like the button); on the last step Enter = save.
 *  - Ctrl+Enter = save on the last step (kept from before); on earlier steps it is swallowed so it can never save early.
 *  - Ctrl+S behaves exactly like Ctrl+Enter (save on the last step, swallowed before it).
 *  - In a wizard (chipsNext) Enter on a chip (pill / radio / checkbox) is also Next: chips are toggled with Space or a click.
 *  - A box marked data-wizard-enter="own-if-text" (the models box) keeps Enter only while it holds text; empty = Next.
 *  - Enter keeps its own job on a multi-line box, a button / chip / link / checkbox / radio, an element that marks itself
 *    data-wizard-enter="own" (e.g. the box that adds a model), and while an IME is composing text.
 *  - A textarea marked data-wizard-enter="plain" (notes of the customer / supplier wizards): Enter = Next / save, Shift+Enter = new line.
 *  - A held-down Enter (auto-repeat) never moves or saves.
 */
export type WizardKeyAction = 'next' | 'save' | 'swallow' | 'none';

export interface KeyInfo { key: string; code?: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean; isComposing?: boolean; keyCode?: number; repeat?: boolean }
export interface TargetInfo { tagName?: string; type?: string; role?: string | null; isContentEditable?: boolean; own?: boolean; chip?: boolean; plain?: boolean }

/** Plain description of a DOM element for wizardKeyAction (kept separate so the rules can be unit-tested without a DOM). */
export function targetInfo(el: EventTarget | null): TargetInfo {
  const h = el as HTMLElement | null;
  if (!h || typeof h.tagName !== 'string') return {};
  const mode = h.dataset?.wizardEnter;
  const typed = typeof (h as HTMLInputElement).value === 'string' && (h as HTMLInputElement).value.trim() !== '';
  const role = h.getAttribute('role');
  // a chip = a pill you toggle with Space / click (never with Enter): marked data-wizard-chip, aria-pressed, or a radio / checkbox
  const chip = h.dataset?.wizardChip !== undefined || h.getAttribute('aria-pressed') !== null || role === 'radio' || role === 'checkbox'
    || (h.tagName === 'INPUT' && ['radio', 'checkbox'].includes((h as HTMLInputElement).type));
  return { tagName: h.tagName, type: (h as HTMLInputElement).type, role, isContentEditable: h.isContentEditable === true, own: mode === 'own' || (mode === 'own-if-text' && typed), chip, plain: mode === 'plain' };
}

const OWN_ENTER_TAGS = new Set(['TEXTAREA', 'BUTTON', 'A', 'SUMMARY']);
const OWN_ENTER_INPUT_TYPES = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image']);
const OWN_ENTER_ROLES = new Set(['button', 'radio', 'checkbox', 'option', 'tab', 'menuitem', 'switch', 'link', 'combobox', 'listbox']);

const isEnter = (e: KeyInfo): boolean => e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter';

/** Ctrl+S (physical key, so it works on an Arabic layout too): save. Not with Shift/Alt. */
export const isCtrlS = (e: KeyInfo): boolean => e.code === 'KeyS' && !!(e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey;

export function wizardKeyAction(e: KeyInfo, t: TargetInfo, last: boolean, chipsNext = false): WizardKeyAction {
  if (isCtrlS(e)) return last && !e.repeat ? 'save' : 'swallow';                 // Ctrl+S = Ctrl+Enter: saves on the last step only; never the browser's "save page"
  if (!isEnter(e)) return 'none';
  if (e.isComposing || e.keyCode === 229) return 'none';                        // an IME is still composing: that Enter confirms the text
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) return last && !e.repeat ? 'save' : 'swallow';
  if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return 'none';
  const tag = (t.tagName ?? '').toUpperCase();
  if (chipsNext && t.chip && !t.own) return e.repeat ? 'swallow' : last ? 'save' : 'next';   // wizards: a chip is toggled by Space / click, Enter = Next
  if ((OWN_ENTER_TAGS.has(tag) && !(t.plain && tag === 'TEXTAREA')) || t.isContentEditable || t.own) return 'none';   // data-wizard-enter="plain" on a textarea: Enter = Next / save, Shift+Enter = new line
  if (tag === 'INPUT' && OWN_ENTER_INPUT_TYPES.has((t.type ?? '').toLowerCase())) return 'none';
  if (t.role && OWN_ENTER_ROLES.has(t.role.toLowerCase())) return 'none';
  if (e.repeat) return 'swallow';
  return last ? 'save' : 'next';
}
