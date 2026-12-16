// Run: npx tsx tests/sync_instance_smoke.ts — the queue knows WHICH journal it is reading.
// Journal sequence numbers restart whenever the database is replaced: a fresh install, or a restore. The queue named its
// documents by <device>_<seq> and the cursor was one number per peer, so everything a new journal wrote below the peer's
// cursor was never read — while the card showed sync working. Migration 026 gave every database an instance id; the queue
// carries it, and the cursor is per (peer, instance). Proven: an install that restarts its sequence and a restore both
// arrive complete on the peer.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { rotateInstance } from '../backend/src/core/sync/instance';
import { fakeFirestore } from './firestore_fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inst-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };
const ph = open('ph.db'); const pc = open('pc.db');
const fake = await fakeFirestore();
const target = { projectId: 'demo', apiKey: 'k', baseUrl: fake.url };
const phClient = createFirestoreClient(target); const pcClient = createFirestoreClient(target);
await phClient.useToken('owner', 'emulator-shop'); await pcClient.useToken('owner', 'emulator-shop');
const phone = () => firestoreExchange(ph.adb, phClient, 'phone');
const computer = () => firestoreExchange(pc.adb, pcClient, 'pc');
const categories = (d: typeof ph.db) => (d.prepare('SELECT name FROM categories ORDER BY name').all() as Array<{ name: string }>).map((r) => r.name);

// 1. the baseline both devices start from: each side has written its own journal, so each has a cursor on the other
ph.db.prepare("INSERT INTO categories (name) VALUES ('بطاريات')").run();
pc.db.prepare("INSERT INTO categories (name) VALUES ('اكسسوار')").run();
await phone(); await computer(); await phone();
check('a row entered on the phone reaches the computer', categories(pc.db).includes('بطاريات'), JSON.stringify(categories(pc.db)));
check('and it is still there after the computer answers', categories(ph.db).includes('بطاريات'), JSON.stringify(categories(ph.db)));
check('and what the computer wrote reaches the phone', categories(ph.db).includes('اكسسوار'), JSON.stringify(categories(ph.db)));

// 2. a fresh install on the phone: a brand-new journal, the same device name, its sequence back at 1
const ph2 = open('ph2.db');
const phone2 = () => firestoreExchange(ph2.adb, phClient, 'phone');
ph2.db.prepare("INSERT INTO categories (name) VALUES ('شواحن')").run();
await phone2(); await computer();
check('what a fresh install writes arrives, though its sequence starts below the computer\'s old cursor',
  categories(pc.db).includes('شواحن'), JSON.stringify(categories(pc.db)));
await phone(); // the old journal still speaks for itself, and its own row is not lost
check('the old journal still reads its own queue', categories(ph.db).includes('بطاريات'), JSON.stringify(categories(ph.db)));

// 3. a restore on the computer: the same rows, a new journal, its sequence back at 1
pc.db.prepare("INSERT INTO categories (name) VALUES ('قبل الاستعادة')").run();
await computer(); await phone();
check('what the computer wrote before the restore reaches the phone', categories(ph.db).includes('قبل الاستعادة'), JSON.stringify(categories(ph.db)));
const before = await pc.adb.get<{ seq: number }>('SELECT MAX(seq) AS seq FROM change_log');
await rotateInstance(pc.adb);
pc.db.prepare('DELETE FROM change_log').run();
pc.db.prepare("DELETE FROM sqlite_sequence WHERE name = 'change_log'").run();
pc.db.prepare("UPDATE categories SET name = 'بعد الاستعادة' WHERE name = 'قبل الاستعادة'").run();
const after = await pc.adb.get<{ seq: number }>('SELECT MAX(seq) AS seq FROM change_log');
check('the restore really did restart the computer\'s sequence', (after?.seq ?? 0) === 1 && (before?.seq ?? 0) >= 1, `${before?.seq} → ${after?.seq}`);
await computer(); await phone(); await phone2();
check('and what it wrote after the restore arrives on the phone, though the row was already applied from the old journal',
  categories(ph.db).includes('بعد الاستعادة'), JSON.stringify(categories(ph.db)));
check('the fresh install reads it too', categories(ph2.db).includes('بعد الاستعادة'), JSON.stringify(categories(ph2.db)));

// 4. nothing bounces back as a duplicate while all that re-reading happens
await phone(); await computer();
check('the computer holds each category once', categories(pc.db).length === new Set(categories(pc.db)).size, JSON.stringify(categories(pc.db)));

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
