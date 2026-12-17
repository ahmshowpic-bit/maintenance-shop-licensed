// Run: npx tsx tests/recent_seed_smoke.ts (from the repo root)
//
// «آخر اللي اتحرك بين الجهازين» must not be flooded by the first fill of a new device: a seeded row is not something he
// changed and sent, and letting it count as 'out' relabelled rows that had ARRIVED from the phone as if they had gone the
// other way. Proven here: a seeded row never appears as outgoing, a real send does, and an arrival still reads as an arrival.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { seedQueueOnce } from '../backend/src/core/sync/firestore';
import { markSent } from '../backend/src/core/database/changeLog';
import { noteRecent, recentChanges } from '../backend/src/core/sync/recent';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recent-seed-'));
const o = openDatabase({ path: path.join(dir, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = new NodeADb(o.db);

await db.run("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387')");
// a row that ARRIVED from the phone, and a real local edit that has not gone out yet
await noteRecent(db, 'customers', 1, 'update');
await db.run("INSERT INTO customers (name, phone) VALUES ('عميل محلي','01000000000')");

const queued = await seedQueueOnce(db, 'pc');
check('the seed queued the rows this device already held', queued >= 2, `queued=${queued}`);
const seeded = await db.all<{ seq: number }>("SELECT seq FROM change_log WHERE actor = 'seed'");
await markSent(db, seeded.map((r) => r.seq));
let list = await recentChanges(db);
check('nothing from the seed is listed as having gone out', list.every((r) => r.direction !== 'out' || r.tbl !== 'customers' || r.label !== 'محمد مصطفى'),
  list.map((r) => `${r.label}:${r.direction}`).join(','));
check('the row that arrived still reads as an arrival', list.some((r) => r.direction === 'in' && r.label === 'محمد مصطفى'), list.map((r) => `${r.label}:${r.direction}`).join(','));

// a real send (a change he made, not the seed) must still show up as outgoing
await db.run('UPDATE customers SET phone = ? WHERE name = ?', '01111245399', 'عميل محلي');
const real = await db.all<{ seq: number }>("SELECT seq FROM change_log WHERE actor IS NULL AND tbl = 'customers'");
await markSent(db, real.map((r) => r.seq));
list = await recentChanges(db);
check('a real send is listed as outgoing', list.some((r) => r.direction === 'out' && r.label === 'عميل محلي'), list.map((r) => `${r.label}:${r.direction}`).join(','));

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
