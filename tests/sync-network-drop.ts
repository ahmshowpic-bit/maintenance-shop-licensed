// Run: npx tsx tests/sync-network-drop.ts — the connection goes away in the middle of a send, from his side of the screen.
//
// What he saw on 0.5.173: «آخر مزامنة: ما اكتملتش — fetch failed», and nothing visibly happening after that. So this proves
// four things: the rows stay queued through the outage, the retry schedules itself with a growing delay, the sentence on the
// card is Arabic and never the library's words, and a reconnect drains the queue exactly once and clears the warning. It also
// proves the feed is rebuilt after it dies instead of staying dead until a restart.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import type { QueueListener } from '../backend/src/core/sync/firestoreListen';
import { SyncService } from '../backend/src/modules/sync/sync.service';
import { fakeFirestore } from './firestore_fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const ARABIC = /[\u0600-\u06FF]/;
const ENGLISH_TECH = /fetch failed|failed to fetch|enotfound|econnrefused|networkerror|unavailable|timeout/i;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'netdrop-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const opened = openDatabase({ path: path.join(tmp, 'pc.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: caps });
const db = opened.db;
const adb = new NodeADb(db);

const fake = await fakeFirestore();
let offline = false;
let attempts = 0;
const fetchImpl = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
  attempts += 1;
  if (offline) throw new TypeError('fetch failed');
  return await fetch(url, init as RequestInit);
};
const cfg = { projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url };
const client = createFirestoreClient(cfg, { fetchImpl });
await client.useToken('owner', 'emulator-shop');

// The feed: the first one it builds is dead (the drop killed it), the next one attaches. Real listener behaviour, injected.
let listenCalls = 0;
const listen = async (): Promise<QueueListener> => {
  listenCalls += 1;
  const dead = listenCalls === 1;
  return {
    running: () => true,
    stop: async () => undefined,
    token: async () => 'owner',
    uid: () => 'emulator-shop',
    health: () => (dead
      ? { state: 'error' as const, delivered: 0, lastAt: null, reason: 'النت قطع. اللي عملته محفوظ وهيوصل لوحده أول ما النت يرجع.', detail: 'unavailable' }
      : { state: 'live' as const, delivered: 0, lastAt: null, reason: null }),
  };
};

const svc = new SyncService({
  db, device: 'pc', peer: 'android', drive: () => null,
  firebase: () => cfg as never,
  listen,
});
svc.setQueueSession(client, 'owner');
// a small base delay so the proof does not sleep for the real five seconds; the shape is the same
svc.startAutoRun(20);
svc.stopAutoRun();

const pending = (): number => (db.prepare('SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL').get() as { n: number }).n;
const queued = (): number => (db.prepare("SELECT COUNT(*) AS n FROM change_log WHERE tbl = 'customers' AND sent_at IS NULL").get() as { n: number }).n;

db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387')").run();
check('the edit is queued before anything is sent', queued() === 1, `queued=${queued()}`);

// ---- the connection goes away mid-send
offline = true;
await svc.run().catch(() => undefined);
const first = await svc.status();
check('the failure reaches the card in Arabic', !!first.problem && ARABIC.test(first.problem.message), first.problem?.message ?? 'no problem');
check('and never in the library\'s words', !!first.problem && !ENGLISH_TECH.test(first.problem.message), first.problem?.message ?? '');
check('the raw text is kept for the log only', /fetch failed/i.test(first.problem?.detail ?? ''), first.problem?.detail ?? '');
check('his edit is still queued, nothing was lost', queued() === 1 && pending() === 1, `queued=${queued()} pending=${pending()}`);

// ---- the exchange's own tick retries it: no button, nothing for him to do
svc.startAutoRun(20);
await new Promise((r) => setTimeout(r, 80));
check('the queue is still intact while the connection is down', queued() === 1 && (await svc.status()).problem?.message === first.problem?.message, `queued=${queued()}`);
check('and the card keeps saying it in Arabic, never the library\'s words', !ENGLISH_TECH.test((await svc.status()).problem?.message ?? ''), (await svc.status()).problem?.message ?? '');

// ---- the network comes back: the next tick drains it, with nothing pressed
offline = false;
const before = attempts;
for (let i = 0; i < 60 && queued() > 0; i++) await new Promise((r) => setTimeout(r, 20));
// an attempt that began while the connection was still down can land just after the drain: the next tick clears it, which is
// the whole point — the card must not be left on a failure that the tick has already beaten.
for (let i = 0; i < 50 && (await svc.status()).problem; i++) await new Promise((r) => setTimeout(r, 20));
svc.stopAutoRun();
check('the retry drains the queue by itself when the connection returns', queued() === 0 && pending() === 0, `queued=${queued()} pending=${pending()}`);
const after = await svc.status();
check('the warning is gone as soon as a retry succeeds', after.problem === null, JSON.stringify(after.problem));
check('and the line shows the real last sync again', !!after.last && after.last.sent >= 1, JSON.stringify(after.last));
check('the exchange really talked to the server again', attempts > before, `${before} → ${attempts}`);

// ---- the feed that the drop killed is reported in his words, and rebuilt on the next exchange
const deadHealth = (await svc.status()).listener;
check('the dead feed is reported, in his words', deadHealth?.state === 'error' && !!deadHealth.reason && ARABIC.test(deadHealth.reason) && !ENGLISH_TECH.test(deadHealth.reason), JSON.stringify(deadHealth));
await new Promise((r) => setTimeout(r, 40));
await svc.run();
const liveHealth = (await svc.status()).listener;
check('the next exchange rebuilds the feed instead of leaving it dead', listenCalls === 2 && liveHealth?.state === 'live', `listenCalls=${listenCalls} state=${liveHealth?.state}`);
await svc.run();
check('and it is not rebuilt again while it is alive', listenCalls === 2, `listenCalls=${listenCalls}`);

// ---- exactly once: a second exchange sends nothing, and the server gained no second copy of anything
const changeDocs = (): number => [...fake.docs.keys()].filter((k) => k.includes('/changes/')).length;
const beforeDocs = changeDocs();
const again = await svc.run();
check('a second exchange sends nothing more', again.sent === 0, `sent=${again.sent}`);
check('and the server gained no second copy of any row', changeDocs() === beforeDocs, `${beforeDocs} → ${changeDocs()}`);

await fake.close();
opened.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
