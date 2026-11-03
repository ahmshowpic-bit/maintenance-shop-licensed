import { useEffect, useRef, useState } from 'react';
import { playChime } from '../lib/alertSound';
import type { AlertTone } from '../lib/alerts';

/** How often a notice pops up, and for how long it stays. Change these two numbers to taste. */
export const NOTICE_EVERY_MS = 60 * 60_000;     // one notice per hour
export const NOTICE_STAY_MS = 25_000;           // …visible for 25 seconds, then it disappears
const FIRST_AFTER_MS = 20_000;                  // first one shortly after the app opens
const RETRY_MS = 30_000;                        // data not loaded yet: look again soon

export interface Notice { key: string; tone: AlertTone }

// Module level so the rotation survives the sidebar re-mounting (e.g. after locking / unlocking the app).
let cursor = 0;
let lastShownAt = 0;

/** Returns the one notice that is on screen right now (or null). Each tick shows the next item in the list, so over time every kind of notice gets its turn: late devices, ready devices, debtors, new version… */
export function useNoticeRotation<T extends Notice>(items: T[], sound: boolean): T | null {
  const [shownKey, setShownKey] = useState<string | null>(null);
  const itemsRef = useRef(items); itemsRef.current = items;
  const soundRef = useRef(sound); soundRef.current = sound;

  useEffect(() => {
    let next: ReturnType<typeof setTimeout> | undefined;
    let hide: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      const list = itemsRef.current;
      if (list.length === 0) { next = setTimeout(show, lastShownAt ? NOTICE_EVERY_MS : RETRY_MS); return; }
      const item = list[cursor % list.length]!;
      cursor += 1;
      lastShownAt = Date.now();
      setShownKey(item.key);
      if (soundRef.current) playChime(item.tone);
      clearTimeout(hide);
      hide = setTimeout(() => setShownKey(null), NOTICE_STAY_MS);
      next = setTimeout(show, NOTICE_EVERY_MS);
    };
    const wait = lastShownAt ? Math.max(0, lastShownAt + NOTICE_EVERY_MS - Date.now()) : FIRST_AFTER_MS;
    next = setTimeout(show, wait);
    return () => { clearTimeout(next); clearTimeout(hide); };
  }, []);

  return items.find((i) => i.key === shownKey) ?? null;
}
