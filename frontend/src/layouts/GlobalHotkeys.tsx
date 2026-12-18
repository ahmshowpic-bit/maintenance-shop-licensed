import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { KEYS, physicalCode } from '@/lib/hotkeys';
import { useHotkey } from '@/lib/useHotkey';

const HINT_KEY = 'ms.shortcutsHintShown';

/**
 * App-wide shortcuts: F1 / ? help, Ctrl+1…9 go to the Nth sidebar page (in the order the sidebar shows them, so it follows the role),
 * Ctrl+L lock. Page shortcuts (F2, F3, search) live in their own page. Renders nothing.
 */
export function GlobalHotkeys({ paths, canLock, onLock, onHelp }: { paths: string[]; canLock: boolean; onLock: () => void; onHelp: () => void }) {
  const navigate = useNavigate();
  useHotkey(KEYS.help, onHelp);
  useHotkey(KEYS.helpAlt, onHelp);
  useHotkey(KEYS.lock, onLock, { enabled: canLock });
  // Ctrl+F or «/»: the search box of the current page (repairs, inventory, customers, suppliers…); nothing happens on a page without one
  const focusSearch = () => {
    const el = document.querySelector<HTMLInputElement>('main input[aria-label^="بحث"], input[aria-label^="بحث"]');
    if (el) { el.focus(); el.select(); }
  };
  useHotkey(KEYS.search, focusSearch);
  useHotkey(KEYS.searchAlt, focusSearch);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const m = /^(?:Digit|Numpad)([1-9])$/.exec(physicalCode(e));
      if (!m || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.repeat) return;
      if (document.querySelector('[role="dialog"]')) return;
      const to = paths[Number(m[1]) - 1];
      if (!to) return;
      e.preventDefault();
      navigate(to);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paths, navigate]);

  // once, the first time the program runs: say that shortcuts exist
  useEffect(() => {
    try {
      if (window.localStorage.getItem(HINT_KEY)) return;
      window.localStorage.setItem(HINT_KEY, '1');
    } catch { return; }
    toast.info('اضغط F1 لمعرفة اختصارات لوحة المفاتيح.', { duration: 7000, id: 'hotkeys-hint' });
  }, []);
  return null;
}
