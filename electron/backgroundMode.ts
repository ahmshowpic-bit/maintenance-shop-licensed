/**
 * Closing the window while a copy is running.
 *
 * The Android app holds a foreground service for every copy, so a copy that was started finishes even when he leaves the
 * app. The PC had nothing like it: closing the window quit the process, and a copy that was uploading died with it — the
 * one thing he asked to remove («طبق نفس الكلام علي نسخه الويندوز»). The rule here is the smallest version of the same
 * promise, kept in one testable place:
 *
 *  - a window closed with nothing running quits at once, exactly as before;
 *  - a window closed while a copy runs does not end the program: it goes to the tray with the stage and the percentage on
 *    it, and the program quits by itself the moment the copy ends;
 *  - the tray's «إغلاق الآن» always quits immediately. Nothing is lost by that: the packed copy and the Drive session are
 *    on disk, and the next launch finishes the upload from the byte Google holds;
 *  - the keep-alive is bounded. A copy stuck on a dead line may not leave the program running forever, so after
 *    KEEPALIVE_MAX_MS the program quits anyway — the copy resumes on the next launch, which is the same path a restart
 *    or a power cut takes.
 *
 * Kept apart from main.ts (which needs Electron) so the decisions are covered by a plain test.
 */

/** How long a closed window may keep the program alive for a running copy before giving up and quitting. */
export const KEEPALIVE_MAX_MS = 30 * 60_000;

/** The shape of status().progress this file needs. */
export interface ProgressLike { phase: string; percent: number; sent: number; total: number }

/** True when the close must wait for the running copy. `quitting` means the program is already on its way out. */
export function shouldFinishWorkFirst(a: { busy: boolean; quitting: boolean }): boolean {
  return a.busy && !a.quitting;
}

/**
 * The tray tooltip: the same stage and percentage the card draws, so the icon that stays behind the window says what it is
 * doing instead of being a mystery. A missing progress is the moment between two steps, not an error.
 */
export function trayLabel(p: ProgressLike | null): string {
  if (!p) return 'جارٍ النسخ الاحتياطي…';
  if (p.phase === 'packing') return 'جارٍ تجهيز النسخة…';
  if (p.phase === 'uploading') return `جارٍ رفع النسخة… ${percentOf(p)}%`;
  if (p.phase === 'downloading') return `جارٍ تنزيل النسخة… ${percentOf(p)}%`;
  if (p.phase === 'checking') return 'جارٍ التأكد من النسخة على Drive…';
  if (p.phase === 'cleanup') return 'جارٍ تنظيف النسخ القديمة…';
  return 'جارٍ النسخ الاحتياطي…';
}

const percentOf = (p: ProgressLike): number => Math.max(0, Math.min(100, Math.round(Number.isFinite(p.percent) ? p.percent : 0)));

/** True once the closed window has waited long enough: quit anyway and let the next launch finish the copy. */
export function keepAliveExpired(startedAtMs: number, nowMs: number, maxMs: number = KEEPALIVE_MAX_MS): boolean {
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(nowMs)) return true;
  return nowMs - startedAtMs >= maxMs;
}

/** The one line he sees when the window closes under a copy, so the program staying alive is expected and not a bug. */
export function closeNotice(): string {
  return 'النسخة الاحتياطية بتشتغل. البرنامج هيفضل شغال في شريط المهام لحد ما تخلص، وبعدها هيقفل لوحده.';
}
