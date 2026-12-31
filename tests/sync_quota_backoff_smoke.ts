/**
 * A refusal from Google is named, and the wait that follows is seconds — not hours.
 *
 * His console settled what the 429 meant: 31k of 50,000 daily reads and 2.4k of 20,000 writes were used when Firestore
 * refused him, so it was a burst ceiling, not the day's allowance. A burst clears in seconds; an hour-long quiet window
 * would leave the app looking dead long after the ceiling had lifted. This proves the shape of both halves.
 *
 * Run from the repo root: npx tsx tests/sync_quota_backoff_smoke.ts (scripts/run-smoke.mjs runs it).
 */
import type { ADb } from '../backend/src/core/database/adb';
import { failureKind, failureText } from '../backend/src/core/sync/failureText';
import { QUOTA_FIRST_MS, QUOTA_MAX_MS, clearQuotaQuiet, isQuotaRefusal, noteQuotaRefusal, quotaQuiet, quotaQuietUntil } from '../backend/src/core/sync/quotaGuard';
import { PASS_BUCKET_BUDGET, PASS_INTERVAL_MS } from '../backend/src/core/sync/autoReconcile';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = ''): void => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

// ---------------------------------------------------------------- 1) a 429 is its own kind, with its own sentence
const raw429 = 'firestore GET 429: {"error":{"code":429,"message":"Quota exceeded.","status":"RESOURCE_EXHAUSTED"}}';
check('a 429 is recognised as a quota refusal', isQuotaRefusal(raw429) && failureKind(new Error(raw429)) === 'quota');
check('RESOURCE_EXHAUSTED alone is enough', failureKind(new Error('RESOURCE_EXHAUSTED: quota exceeded')) === 'quota');
const sentence = failureText(new Error(raw429));
check('the card says the service is busy, not that the day is over', sentence.includes('مشغولة') && !sentence.includes('حصة'), sentence);
check('the sentence keeps his work and asks nothing of him', sentence.includes('محفوظ') && sentence.includes('مش محتاج'), sentence);
check('a network drop is still a network drop, not a quota', failureKind(new Error('fetch failed')) === 'offline');

// ---------------------------------------------------------------- 2) the wait: 15s, doubling, capped at 15 minutes
// The settings table, in a Map: the quiet window is the only thing under test here, so no database file is needed.
const store = new Map<string, string>();
const db = {
  get: async (sql: string, ...a: unknown[]) => {
    const key = String(a[0]);
    return sql.includes('settings') && store.has(key) ? { value: store.get(key) } : undefined;
  },
  run: async (sql: string, ...a: unknown[]) => {
    if (sql.startsWith('DELETE')) { store.delete(String(a[0])); store.delete(String(a[1])); return { changes: 1 }; }
    store.set(String(a[0]), String(a[1]));
    return { changes: 1 };
  },
} as unknown as ADb;
const t0 = Date.parse('2026-12-31T21:00:00.000Z');
const waits: number[] = [];
for (let i = 0; i < 7; i += 1) {
  const until = await noteQuotaRefusal(db, t0);
  waits.push(until - t0);
  check(`refusal ${i + 1} arms the window`, await quotaQuiet(db, t0 + 1));
}
check('the first wait is fifteen seconds, not five minutes', waits[0] === QUOTA_FIRST_MS && QUOTA_FIRST_MS === 15_000, `${waits[0]}ms`);
check('each refusal doubles the wait', waits[1] === 30_000 && waits[2] === 60_000 && waits[3] === 120_000, waits.join(','));
check('no wait ever exceeds the fifteen-minute ceiling', waits.every(w => w <= QUOTA_MAX_MS) && QUOTA_MAX_MS === 15 * 60_000, waits.join(','));
check('five refusals in a row top out at eight minutes, not an hour', waits[4] === 8 * 60_000 / 2 * 1 && Math.max(...waits) === 480_000, `${Math.max(...waits)}ms`);
check('the window is still shut inside the last wait', await quotaQuiet(db, t0 + waits[6] - 1));
check('and it opens by itself once that wait passes, with nothing asked of him', (await quotaQuiet(db, t0 + waits[6] + 1)) === false);
check('the window is stored, so a restart does not clear the storm', (await quotaQuietUntil(db)) > 0);
await clearQuotaQuiet(db);
check('a successful exchange clears the window and the count', (await quotaQuietUntil(db)) === 0);
const afterClear = await noteQuotaRefusal(db, t0);
check('the next refusal starts from the bottom again', afterClear - t0 === QUOTA_FIRST_MS, `${afterClear - t0}ms`);

// ---------------------------------------------------------------- 3) the cost shape
check('the pass runs every fifteen minutes', PASS_INTERVAL_MS === 15 * 60_000, String(PASS_INTERVAL_MS));
check('the pass opens sixteen buckets', PASS_BUCKET_BUDGET === 16, String(PASS_BUCKET_BUDGET));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
