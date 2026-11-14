import { useEffect, useRef } from 'react';

const EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;

/** Calls `onIdle` once after `minutes` without any mouse / keyboard / touch activity (0 = never). */
export function useIdleLock(minutes: number, enabled: boolean, onIdle: () => void): void {
  const cb = useRef(onIdle);
  useEffect(() => { cb.current = onIdle; });
  useEffect(() => {
    if (!enabled || minutes <= 0) return;
    let last = Date.now();
    const bump = (): void => { last = Date.now(); };
    for (const e of EVENTS) window.addEventListener(e, bump, { passive: true });
    const timer = window.setInterval(() => {
      if (Date.now() - last >= minutes * 60_000) { window.clearInterval(timer); cb.current(); }
    }, 10_000);
    return () => { window.clearInterval(timer); for (const e of EVENTS) window.removeEventListener(e, bump); };
  }, [minutes, enabled]);
}
