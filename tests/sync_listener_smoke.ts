// Run: npx tsx tests/sync_listener_smoke.ts — the queue is watched while the program is open.
// A change made on the other device lands here in seconds instead of on the next launch, through the same merge. Two things
// must hold: the same document arriving by the watch and by the drain is applied once, and a watch that dies mid-session
// leaves the run-on-open path working.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { firestoreExchange, applyRemote } from '../backend/src/core/sync/firestore';
import { watchQueue } from '../backend/src/core/sync/watch';
import { fakeFirestore } from './firestore_fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };
const ph = open('ph.db'); const pc = open('pc.db');
const fake = await fakeFirestore();
const target = { projectId: 'demo', apiKey: 'k', baseUrl: fake.url };
const phClient = createFirestoreClient(target); const pcClient = createFirestoreClient(target);
await phClient.signIn('s@e.test', 'pw'); await pcClient.signIn('s@e.test', 'pw');
const categories = (d: typeof ph.db) => (d.prepare('SELECT name FROM categories ORDER BY name').all() as Array<{ name: string }>).map((r) => r.name);

// both devices announce themselves first, so each knows who the other is
await firestoreExchange(ph.adb, phClient, 'phone');
await firestoreExchange(pc.adb, pcClient, 'pc');

// the computer types something while the phone is open
pc.db.prepare("INSERT INTO categories (name) VALUES ('قسم من الكومبيوتر')").run();
await firestoreExchange(pc.adb, pcClient, 'pc');

const watch = watchQueue(ph.adb, phClient, 'phone', { intervalMs: 60_000 });   // the interval is not what is under test
const first = await watch.tick();
check('the watched queue delivers the change while the phone is open', categories(ph.db).includes('قسم من الكومبيوتر'), JSON.stringify(first));

// the same document again, by the drain the run-on-open path uses: it must not be applied a second time
const drain = await applyRemote(ph.adb, phClient, 'pc');
const rows = (ph.db.prepare("SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم من الكومبيوتر'").get() as { n: number }).n;
check('the same change arriving by the drain applies nothing new', drain.read === 0 && rows === 1, `read=${drain.read} rows=${rows}`);
check('…and the category is still there exactly once', rows === 1, `rows=${rows}`);

// a watch that dies mid-session: the next open still syncs
watch.stop();
check('the watch reports itself stopped', !watch.running());
pc.db.prepare("INSERT INTO categories (name) VALUES ('قسم بعد ما الواتش مات')").run();
await firestoreExchange(pc.adb, pcClient, 'pc');
const afterDeath = await firestoreExchange(ph.adb, phClient, 'phone');    // exactly what the app does when it opens
check('after the watch died, the run-on-open path still brings the change',
  categories(ph.db).includes('قسم بعد ما الواتش مات'), JSON.stringify({ read: afterDeath.read }));

// and a fresh watch picks up from the cursor, not from the beginning
const second = watchQueue(ph.adb, phClient, 'phone', { intervalMs: 60_000 });
const resumed = await second.tick();
second.stop();
check('a new watch resumes from the cursor and re-reads nothing', resumed.read === 0, JSON.stringify(resumed));

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
