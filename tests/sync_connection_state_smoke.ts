/**
 * His question: «ليه المزامنه في حاله محاوله الاتصال دايما ليه مش مستقرة متصل فقط طالما الاتنين متوصلين بنت» — why does it
 * always read "trying to connect" when both devices are online? The card was describing the tick, not the connection: between
 * ticks there is no attempt, so it fell back to "trying" and flickered.
 *
 * Proved here: a run of successful exchanges stays «متصل» across every moment between them (never «بيحاول»); one induced
 * failure moves it to «بيحاول» with its reason; the next success returns it to «متصل»; a real stop reads «متوقف» with its
 * reason; and «متصل» always carries the last successful exchange, so it is evidenced rather than asserted.
 * Run from the repo root: node --import tsx tests/sync_connection_state_smoke.ts
 */
import { connectionStateOf, CONNECTED_RECENT_MS } from '../frontend/src/modules/settings/lib/connectionState';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const at = (minAgo: number): string => new Date(Date.parse('2026-12-20T19:00:00.000Z') - minAgo * 60_000).toISOString();
const now = Date.parse('2026-12-20T19:00:00.000Z');

// ── 1. a healthy pair stays «متصل» between ticks, never «بيحاول» ─────────────────────────────────────────────────────
const success = at(2);
const kinds = new Set<string>();
for (let tick = 0; tick < 120; tick += 1) {
  // 120 ticks over ten minutes, with the last success always two minutes old: exactly the state between exchanges
  kinds.add(connectionStateOf({ nowMs: now + tick * 5_000, lastSuccessAt: success, lastFailureAt: null, failureReason: null, stoppedReason: null }).kind);
}
check('a connected pair never reads as trying, across 120 ticks', kinds.size === 1 && kinds.has('connected'), [...kinds].join(','));
const connected = connectionStateOf({ nowMs: now, lastSuccessAt: success, lastFailureAt: null, failureReason: null, stoppedReason: null });
check('the resting state says «متصل»', connected.title === 'متصل', connected.title);
check('and it carries the last successful exchange', connected.lastSuccessAt === success, String(connected.lastSuccessAt));
check('with nothing to apologise for', connected.text === '' && connected.reason === null, `${connected.text} / ${connected.reason}`);

// ── 2. one failure moves it to «بيحاول», with the reason ────────────────────────────────────────────────────────────
const failed = connectionStateOf({ nowMs: now, lastSuccessAt: success, lastFailureAt: at(0), failureReason: 'exchange-failed', stoppedReason: null });
check('a failure after a success reads «بيحاول»', failed.title === 'بيحاول' && failed.kind === 'trying', failed.title);
check('and says what happened in his words', /ستُعاد المحاولة/.test(failed.text), failed.text);
const publishFailed = connectionStateOf({ nowMs: now, lastSuccessAt: success, lastFailureAt: at(0), failureReason: 'publish-failed', stoppedReason: null });
check('a named reason gets its own sentence, not a generic one', publishFailed.text !== failed.text && /تجهيز البيانات/.test(publishFailed.text), publishFailed.text);

// ── 3. the next success returns it to «متصل» ────────────────────────────────────────────────────────────────────────
const recovered = connectionStateOf({ nowMs: now, lastSuccessAt: at(0), lastFailureAt: at(1), failureReason: 'exchange-failed', stoppedReason: null });
check('the next success is «متصل» again, not stuck on trying', recovered.title === 'متصل', recovered.title);
check('because the success is the newer of the two', recovered.kind === 'connected' && recovered.lastSuccessAt === at(0));

// ── 4. a real stop is «متوقف», with its reason ──────────────────────────────────────────────────────────────────────
for (const reason of ['disconnected', 'fenced', 'locked', 'no-session']) {
  const stopped = connectionStateOf({ nowMs: now, lastSuccessAt: success, lastFailureAt: null, failureReason: null, stoppedReason: reason });
  check(`«متوقف» for ${reason}`, stopped.kind === 'stopped' && stopped.title === 'متوقف' && stopped.reason === reason, `${stopped.title} / ${stopped.reason}`);
  check(`and it explains ${reason} in a sentence`, stopped.text.length > 10 && !/[a-z-]{4,}/.test(stopped.text), stopped.text);
}

// ── 5. a success that is no longer recent is not claimed as connected ───────────────────────────────────────────────
const stale = connectionStateOf({ nowMs: now, lastSuccessAt: at(CONNECTED_RECENT_MS / 60_000 + 5), lastFailureAt: null, failureReason: null, stoppedReason: null });
check('an old success does not pretend to be connected now', stale.kind === 'trying', `${stale.kind} (${stale.lastSuccessAt})`);
check('but it is still shown, so he can see when it last worked', stale.lastSuccessAt !== null);
const never = connectionStateOf({ nowMs: now, lastSuccessAt: null, lastFailureAt: null, failureReason: null, stoppedReason: null });
check('a device that never exchanged says so plainly', never.kind === 'trying' && /لم يتم تبادل/.test(never.text), never.text);

// ── 6. no machine words ever reach him ──────────────────────────────────────────────────────────────────────────────
const all = [connected, failed, publishFailed, recovered, never, stale,
  ...['disconnected', 'fenced', 'locked', 'no-session'].map((r) => connectionStateOf({ nowMs: now, lastSuccessAt: success, lastFailureAt: null, failureReason: null, stoppedReason: r }))];
check('no state leaks an English or hyphenated reason into his sentence', all.every((s) => !/[a-z]-[a-z]/.test(s.text)), JSON.stringify(all.map((s) => s.text)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
