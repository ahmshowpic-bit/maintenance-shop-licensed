// Run: npx tsx tests/sync_listener_apply_smoke.ts — the pushed feed and the drain apply the same change once.
// The listener cannot be exercised here (it speaks WebChannel; the proofs use a REST fake), so what IS proven is the half that
// matters and stays proven: the documents the listener hands over go through applyDocuments, exactly like the REST drain, and a
// change that arrives by both paths produces one row. Plus the pruning that keeps a long-lived shop inside his plan.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient, type ChangeDocument } from '../backend/src/core/sync/firestoreClient';
import { firestoreExchange, applyDocuments, applyRemote } from '../backend/src/core/sync/firestore';
import { pruneQueue } from '../backend/src/core/sync/prune';
import { fakeFirestore } from './firestore_fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };
const ph = open('ph.db'); const pc = open('pc.db');
const fake = await fakeFirestore();
const target = { projectId: 'demo', apiKey: 'k', baseUrl: fake.url };
const phClient = createFirestoreClient(target); const pcClient = createFirestoreClient(target);
await phClient.useToken('owner', 'emulator-shop'); await pcClient.useToken('owner', 'emulator-shop');

await firestoreExchange(ph.adb, phClient, 'phone');
await firestoreExchange(pc.adb, pcClient, 'pc');
pc.db.prepare("INSERT INTO categories (name) VALUES ('قسم من الكومبيوتر')").run();
await firestoreExchange(pc.adb, pcClient, 'pc');

// what the listener would hand over: the same documents the queue holds, in order
const docs: ChangeDocument[] = [...fake.docs.entries()]
  .filter(([, d]) => d.fields.device?.stringValue === 'pc' && d.fields.tbl?.stringValue === 'categories')
  .map(([, d]) => ({
    id: d.name.split('/').pop() ?? '', instance: d.fields.instance?.stringValue ?? '', seq: Number(d.fields.seq?.integerValue ?? 0),
    device: 'pc', tbl: String(d.fields.tbl?.stringValue ?? ''), rowId: Number(d.fields.rowId?.integerValue ?? 0),
    op: String(d.fields.op?.stringValue ?? ''), at: String(d.fields.at?.stringValue ?? ''),
    row: d.fields.row?.stringValue ?? null, uid: d.fields.uid?.stringValue || null, agreed: d.fields.agreed?.booleanValue === true,
    parents: d.fields.parents?.stringValue || '[]',
  }));
const fed = await applyDocuments(ph.adb, 'pc', docs);
check('the feed\'s documents land through the same merge', (fed.inserted.categories ?? 0) === 1
  && (ph.db.prepare("SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم من الكومبيوتر'").get() as { n: number }).n === 1);

// the same documents again, this time by the drain the run-on-open path uses
const drain = await applyRemote(ph.adb, phClient, 'pc');
check('the same change arriving by the drain applies nothing new', drain.read === 0 && (drain.applied?.inserted.categories ?? 0) === 0, JSON.stringify({ read: drain.read }));
check('and the row is still there exactly once', (ph.db.prepare("SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم من الكومبيوتر'").get() as { n: number }).n === 1);

// the feed delivering a document twice (a reconnect replays it) changes nothing either
const again = await applyDocuments(ph.adb, 'pc', docs);
check('a replayed document from a reconnect applies nothing new', (again.inserted.categories ?? 0) === 0
  && (ph.db.prepare("SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم من الكومبيوتر'").get() as { n: number }).n === 1, JSON.stringify(again.inserted));

// a feed that dies mid-session: the next open still syncs, because the run-on-open path is untouched
pc.db.prepare("INSERT INTO categories (name) VALUES ('قسم بعد ما الفيد وقف')").run();
await firestoreExchange(pc.adb, pcClient, 'pc');
const afterDeath = await firestoreExchange(ph.adb, phClient, 'phone');
check('after the feed died, the run-on-open path still brings the change',
  (ph.db.prepare("SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم بعد ما الفيد وقف'").get() as { n: number }).n === 1,
  JSON.stringify({ read: afterDeath.read }));

// ---- pruning: history he will never read does not accumulate
const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
ph.db.prepare("INSERT INTO change_log (tbl, row_id, op, at, sent_at) VALUES ('categories', 1, 'update', ?, ?)").run(old, old);
ph.db.prepare("INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, remote_row, resolved_at) VALUES ('items', 999001, 0, 'rejected', '{}', ?)").run(old);
ph.db.prepare("INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, remote_row) VALUES ('items', 999002, 0, 'rejected', '{}')").run();
ph.db.prepare("INSERT INTO sync_report (tbl, remote_id, detail, at, seen_at) VALUES ('stock_movements', 999001, 'قديم', ?, ?)").run(old, old);
ph.db.prepare("INSERT INTO sync_report (tbl, remote_id, detail) VALUES ('stock_movements', 999002, 'لسه ما اتشافش')").run();
ph.db.prepare("INSERT INTO sync_agreed (tbl, local_id, rejected, at) VALUES ('items', 999003, NULL, ?)").run(old);
const before = {
  journal: (ph.db.prepare('SELECT COUNT(*) AS n FROM change_log').get() as { n: number }).n,
  conflicts: (ph.db.prepare('SELECT COUNT(*) AS n FROM sync_conflict').get() as { n: number }).n,
  reports: (ph.db.prepare('SELECT COUNT(*) AS n FROM sync_report').get() as { n: number }).n,
};
const counts = await pruneQueue(ph.adb, { days: 30 });
check('a delivered journal entry older than the window is dropped', counts.journal >= 1, JSON.stringify(counts));
check('an answered question is dropped, an open one is kept',
  (ph.db.prepare('SELECT COUNT(*) AS n FROM sync_conflict WHERE remote_id = 999001').get() as { n: number }).n === 0
  && (ph.db.prepare('SELECT COUNT(*) AS n FROM sync_conflict WHERE remote_id = 999002').get() as { n: number }).n === 1);
check('a seen report is dropped, an unseen one is kept',
  (ph.db.prepare('SELECT COUNT(*) AS n FROM sync_report WHERE remote_id = 999001').get() as { n: number }).n === 0
  && (ph.db.prepare('SELECT COUNT(*) AS n FROM sync_report WHERE remote_id = 999002').get() as { n: number }).n === 1);
check('an agreement for a row that no longer exists is dropped',
  (ph.db.prepare("SELECT COUNT(*) AS n FROM sync_agreed WHERE tbl = 'items' AND local_id = 999003").get() as { n: number }).n === 0);
check('nothing open was touched: the queue still works',
  (ph.db.prepare('SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL').get() as { n: number }).n >= 1
  && (ph.db.prepare('SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL').get() as { n: number }).n === 0,
  JSON.stringify(before));

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
