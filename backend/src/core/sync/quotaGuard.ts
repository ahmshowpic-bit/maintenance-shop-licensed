/**
 * When Google says the allowance is spent, asking again is the one thing that makes it worse.
 *
 * Firestore answers 429 RESOURCE_EXHAUSTED both for a burst ceiling and for the day's allowance, and every retry is
 * another read against the same exhausted quota. The exchange used to keep its five-second rhythm straight through it,
 * so the app answered a refusal by asking harder and never recovered.
 *
 * This is the quiet window: armed on the first refusal, doubled on each refusal after it, cleared by the first
 * successful exchange. It is stored in settings, so closing and reopening the program does not reset the storm.
 */
import type { ADb } from '../database/adb';

export const QUOTA_QUIET_KEY = 'sync_quota_quiet_until';
export const QUOTA_TRIES_KEY = 'sync_quota_quiet_tries';
/**
 * Seconds, not hours. His console settled it: 31k of 50,000 daily reads and 2.4k of 20,000 writes were used when Google
 * refused — so the refusal was a burst ceiling, not the day's allowance. A burst clears in seconds or a minute, and an
 * hour-long quiet window would leave the app looking dead long after the ceiling had lifted. 15s, doubling, capped at
 * fifteen minutes: enough to stop a storm, short enough that nobody notices the wait.
 */
export const QUOTA_FIRST_MS = 15_000;
export const QUOTA_MAX_MS = 15 * 60_000;

export const isQuotaRefusal = (e: unknown): boolean => {
  const raw = typeof e === 'string' ? e : `${(e as { code?: unknown })?.code ?? ''} ${(e as { message?: unknown })?.message ?? ''}`;
  return /429|resource[_ ]exhausted|quota exceeded|quota_exceeded|too many requests/i.test(raw);
};

/** Until when this device has agreed to stay quiet. 0 means not quiet. */
export async function quotaQuietUntil(db: ADb): Promise<number> {
  const row = await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', QUOTA_QUIET_KEY).catch(() => undefined);
  const at = Number(row?.value ?? 0);
  return Number.isFinite(at) ? at : 0;
}

export async function quotaQuiet(db: ADb, nowMs = Date.now()): Promise<boolean> {
  return (await quotaQuietUntil(db)) > nowMs;
}

/** Arms or extends the quiet window. Returns when it now ends, so the caller can say it in his words. */
export async function noteQuotaRefusal(db: ADb, nowMs = Date.now()): Promise<number> {
  const triesRow = await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', QUOTA_TRIES_KEY).catch(() => undefined);
  const tries = Math.min(5, Math.max(0, Number(triesRow?.value ?? 0) || 0));
  const wait = Math.min(QUOTA_MAX_MS, QUOTA_FIRST_MS * 2 ** tries);
  const until = nowMs + wait;
  await db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', QUOTA_QUIET_KEY, String(until)).catch(() => undefined);
  await db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', QUOTA_TRIES_KEY, String(tries + 1)).catch(() => undefined);
  return until;
}

/** A successful exchange says the allowance is back: nothing quiet, and the next refusal starts from the bottom. */
export async function clearQuotaQuiet(db: ADb): Promise<void> {
  await db.run('DELETE FROM settings WHERE key IN (?, ?)', QUOTA_QUIET_KEY, QUOTA_TRIES_KEY).catch(() => undefined);
}
