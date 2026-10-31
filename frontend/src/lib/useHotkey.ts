import { useEffect, useRef } from 'react';
import { isTypingTarget, matchesCombo, type Combo } from './hotkeys';

export interface HotkeyOptions {
  /** Fire while typing in a field. Default: yes for Ctrl+… and F-keys, no for single characters like "/". */
  whenTyping?: boolean;
  /** Fire while a dialog is open. Default: no (page shortcuts must not act behind a dialog). */
  inDialog?: boolean;
  enabled?: boolean;
}

/** Window-level shortcut. The handler may change on every render; the listener is only re-attached when the key changes. */
export function useHotkey(combo: Combo, handler: (e: KeyboardEvent) => void, opts: HotkeyOptions = {}): void {
  const latest = useRef(handler);
  useEffect(() => { latest.current = handler; });
  const { code, ctrl, shift } = combo;
  const { whenTyping, inDialog, enabled = true } = opts;
  useEffect(() => {
    if (!enabled) return;
    const c: Combo = { code, ctrl, shift };
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || !matchesCombo(e, c)) return;
      const typingOk = whenTyping ?? (!!ctrl || /^F\d+$/.test(code));
      if (!typingOk && isTypingTarget(e.target)) return;
      if (!inDialog && document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      latest.current(e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [code, ctrl, shift, whenTyping, inDialog, enabled]);
}
