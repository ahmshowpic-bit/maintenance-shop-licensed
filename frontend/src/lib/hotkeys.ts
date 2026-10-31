/**
 * Keyboard shortcuts match the PHYSICAL key (KeyboardEvent.code), not the typed character, so they work the same on an Arabic
 * keyboard layout ("F" and "/" are the same keys whatever language is active).
 */
export interface Combo { code: string; ctrl?: boolean; shift?: boolean }

type KeyLike = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>
export function matchesCombo(e: KeyLike, c: Combo): boolean {
  return e.code === c.code && (e.ctrlKey || e.metaKey) === !!c.ctrl && e.shiftKey === !!c.shift && !e.altKey;
}

/** Typing in a field: single-key shortcuts such as "/" must not steal the character. */
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable === true;
}

/** Ctrl+Enter / Ctrl+Shift+Enter inside a form: save, or save and start the next one. */
export function saveIntent(e: KeyLike): 'close' | 'new' | null {
  if (e.code !== 'Enter' && e.code !== 'NumpadEnter') return null;
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  return e.shiftKey ? 'new' : 'close';
}

export const KEYS = {
  help: { code: 'F1' }, helpAlt: { code: 'Slash', shift: true },
  quick: { code: 'F2' }, newRepair: { code: 'F3' },
  search: { code: 'KeyF', ctrl: true }, searchAlt: { code: 'Slash' },
  lock: { code: 'KeyL', ctrl: true },
} as const satisfies Record<string, Combo>;
export const navCombo = (n: number): Combo => ({ code: `Digit${n}`, ctrl: true });

export interface ShortcutInfo { keys: string[]; label: string }
export const SHORTCUT_GROUPS: Array<{ title: string; items: ShortcutInfo[] }> = [
  { title: 'الصيانة', items: [
    { keys: ['F2'], label: 'طياري: تسجيل شغل سريع (عميل ماشي على الفور)' },
    { keys: ['F3'], label: 'عملية صيانة جديدة (استلام جهاز)' },
    { keys: ['Ctrl', 'F'], label: 'التركيز على خانة البحث (أو زر /)' },
  ] },
  { title: 'داخل نافذة طياري / عملية جديدة', items: [
    { keys: ['Ctrl', 'Enter'], label: 'حفظ وقفل النافذة' },
    { keys: ['Ctrl', 'Shift', 'Enter'], label: 'حفظ وفتح طياري جديدة فاضية للعميل اللي بعده' },
    { keys: ['↑', '↓', 'Enter'], label: 'التنقل بين نتائج القطع واختيار قطعة' },
    { keys: ['Esc'], label: 'قفل النافذة' },
  ] },
  { title: 'عام', items: [
    { keys: ['Ctrl', '1…9'], label: 'التنقل بين صفحات القائمة الجانبية بالترتيب' },
    { keys: ['Ctrl', 'L'], label: 'قفل البرنامج (لو الرمز مفعّل)' },
    { keys: ['F1'], label: 'عرض هذه القائمة (أو علامة ؟)' },
  ] },
];
