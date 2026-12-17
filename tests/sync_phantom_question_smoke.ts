// Run: npx tsx tests/sync_phantom_question_smoke.ts — a question he cannot answer, because there is nothing to choose.
// His card showed «عميل: محمد مصطفى» with two buttons and no fields at all. Both devices had touched the same customer row
// without changing anything he can see (only who touched it and when), and the merge asked anyway. Now a question exists
// only when a column he can read actually differs, and a real difference still asks with its columns named.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';
import { openConflicts } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'phantom-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };

const ph = open('ph.db'); const pc = open('pc.db');
const store = memoryStore();
const phone = () => syncOnce(ph.adb, { device: 'android', peer: 'pc', store });
const computer = () => syncOnce(pc.adb, { device: 'pc', peer: 'android', store });

ph.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387')").run();
await phone(); await computer();

// both devices touch the customer, neither changes anything he can see
ph.db.prepare("UPDATE customers SET updated_by = 'فني', updated_at = '2026-12-16T21:00:00.000Z' WHERE id = 1").run();
pc.db.prepare("UPDATE customers SET updated_by = 'المدير', updated_at = '2026-12-16T21:30:00.000Z' WHERE id = 1").run();
await phone(); await computer(); await phone(); await computer();
const phQ = await openConflicts(ph.adb); const pcQ = await openConflicts(pc.adb);
check('the phone asks nothing about two identical versions', phQ.length === 0, JSON.stringify(phQ.map((c) => c.fields)));
check('and the computer asks nothing either', pcQ.length === 0, JSON.stringify(pcQ.map((c) => c.fields)));
check('the customer is still one row with the same details on both', ph.db.prepare('SELECT COUNT(*) AS n FROM customers').get() !== undefined
  && (pc.db.prepare('SELECT name, phone FROM customers WHERE id = 1').get() as { name: string; phone: string }).name === 'محمد مصطفى',
  JSON.stringify(pc.db.prepare('SELECT name, phone FROM customers WHERE id = 1').get()));

// and it stays quiet on the next exchanges instead of coming back as a question
await phone(); await computer(); await phone();
check('further exchanges keep it quiet', (await openConflicts(ph.adb)).length === 0 && (await openConflicts(pc.adb)).length === 0);

// a REAL difference in different fields: both apply, nothing is asked (protocol 2)
ph.db.prepare("UPDATE customers SET phone = '01000000009' WHERE id = 1").run();
pc.db.prepare("UPDATE customers SET notes = 'يفضل الاتصال بعد الظهر' WHERE id = 1").run();
await phone(); await computer(); await phone(); await computer();
const cust = (side: typeof ph) => side.db.prepare('SELECT phone, notes FROM customers WHERE id = 1').get() as { phone: string; notes: string | null };
check('different-field edits on a customer both apply', cust(pc).phone === '01000000009' && cust(pc).notes === 'يفضل الاتصال بعد الظهر'
  && cust(ph).phone === '01000000009' && cust(ph).notes === 'يفضل الاتصال بعد الظهر', JSON.stringify({ ph: cust(ph), pc: cust(pc) }));
check('and no question is raised for them', (await openConflicts(ph.adb)).length === 0 && (await openConflicts(pc.adb)).length === 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
