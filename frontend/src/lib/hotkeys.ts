/**
 * Keyboard shortcuts match the PHYSICAL key (KeyboardEvent.code), not the typed character, so they work the same on an Arabic
 * keyboard layout ("F" and "/" are the same keys whatever language is active).
 */
export interface Combo { code: string; ctrl?: boolean; shift?: boolean }

type KeyLike = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'> & { key?: string }

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
/** Normal case: the physical key (`code`). Only when the system gives no code (some remote-desktop / virtual keyboards), fall back to the typed character, Arabic or Latin. */
export function physicalCode(e: Pick<KeyboardEvent, 'code'> & { key?: string }): string {
  if (e.code && e.code !== 'Unidentified') return e.code;
  const k = e.key ?? '';
  if (/^[0-9]$/.test(k)) return `Digit${k}`;
  const ar = ARABIC_DIGITS.indexOf(k);
  if (ar >= 0) return `Digit${ar}`;
  const letter: Record<string, string> = { f: 'KeyF', F: 'KeyF', 'ب': 'KeyF', l: 'KeyL', L: 'KeyL', 'م': 'KeyL', s: 'KeyS', S: 'KeyS', 'س': 'KeyS', p: 'KeyP', P: 'KeyP', 'ح': 'KeyP', '/': 'Slash', '؟': 'Slash', '?': 'Slash', 'ظ': 'Slash' };
  return letter[k] ?? '';
}
export function matchesCombo(e: KeyLike, c: Combo): boolean {
  return physicalCode(e) === c.code && (e.ctrlKey || e.metaKey) === !!c.ctrl && e.shiftKey === !!c.shift && !e.altKey;
}

/** Typing in a field: single-key shortcuts such as "/" must not steal the character. */
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable === true;
}

/** Ctrl+Enter or Ctrl+S inside a form: save. */
export function isSaveKey(e: KeyLike): boolean {
  const code = physicalCode(e);
  return (code === 'Enter' || code === 'NumpadEnter' || code === 'KeyS') && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey;
}

export const KEYS = {
  help: { code: 'F1' }, helpAlt: { code: 'Slash', shift: true },
  quick: { code: 'F2' }, newRepair: { code: 'F3' }, newItem: { code: 'F4' }, newCustomer: { code: 'F5' }, findDevice: { code: 'F6' },
  search: { code: 'KeyF', ctrl: true }, searchAlt: { code: 'Slash' },
  lock: { code: 'KeyL', ctrl: true },
} as const satisfies Record<string, Combo>;
export const navCombo = (n: number): Combo => ({ code: `Digit${n}`, ctrl: true });

export interface ShortcutInfo { keys: string[]; label: string }
export const SHORTCUT_GROUPS: Array<{ title: string; items: ShortcutInfo[] }> = [
  { title: 'فتح سريع (من أي صفحة)', items: [
    { keys: ['F2'], label: 'طياري: تسجيل عمل سريع (عميل على عجلة)' },
    { keys: ['F3'], label: 'عملية صيانة جديدة (استلام جهاز)' },
    { keys: ['F4'], label: 'صنف جديد في المخزون' },
    { keys: ['F5'], label: 'عميل جديد' },
    { keys: ['F6'], label: 'فتح جهاز برقمه وتسليمه' },
  ] },
  { title: 'البحث', items: [
    { keys: ['Ctrl', 'F'], label: 'التركيز على خانة البحث في أي صفحة فيها بحث (أو زر /)' },
  ] },
  { title: 'داخل نافذة طياري / عملية جديدة', items: [
    { keys: ['Ctrl', 'Enter'], label: 'حفظ' },
    { keys: ['↑', '↓', 'Enter'], label: 'التنقل بين نتائج القطع واختيار قطعة' },
    { keys: ['Esc'], label: 'قفل النافذة' },
  ] },
  { title: 'داخل المعالجات (استلام جهاز F3 / صنف جديد F4)', items: [
    { keys: ['Enter'], label: 'الخطوة التالية (وفي الخطوة الأخيرة: حفظ). لا يعمل داخل الملاحظات ولا على الأزرار' },
    { keys: ['Ctrl', 'Enter'], label: 'حفظ (في الخطوة الأخيرة فقط)' },
    { keys: ['Esc'], label: 'قفل المعالج' },
  ] },
  { title: 'عام', items: [
    { keys: ['Ctrl', 'S'], label: 'حفظ في أي نافذة أو معالج مفتوح (مثل Ctrl+Enter؛ في المعالج في الخطوة الأخيرة فقط). لا يعمل في نوافذ الحذف' },
    { keys: ['Ctrl', 'P'], label: 'طباعة التقرير (في صفحة التقارير فقط)' },
    { keys: ['Ctrl', '1…9'], label: 'التنقل بين صفحات القائمة الجانبية بالترتيب' },
    { keys: ['Ctrl', 'L'], label: 'قفل البرنامج (إذا كان الرمز مفعّلًا)' },
    { keys: ['F1'], label: 'عرض هذه القائمة (أو علامة ؟)' },
  ] },
];
