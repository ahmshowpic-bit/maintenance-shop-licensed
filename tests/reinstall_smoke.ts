// Run: npx tsx tests/reinstall_smoke.ts
//
// Regression case 2, second half — a fresh reinstall, which is a different failure from a restore that rolls the journal back.
// The phone comes back as a new installation with its own empty journal. The computer must not treat that new journal as a
// continuation of the old one (its cursor belongs to a journal that no longer exists), and it must not lose what it holds.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reinstall-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return o;
};
const pcDb = open('pc.db');
const oldPhone = open('ph-old.db');
const newPhone = open('ph-new.db');
const pc = new NodeADb(pcDb.db);
const ph1 = new NodeADb(oldPhone.db);
const ph2 = new NodeADb(newPhone.db);
const store = memoryStore();
const asOld = () => syncOnce(ph1, { device: 'android', peer: 'pc', store });
const asNew = () => syncOnce(ph2, { device: 'android', peer: 'pc', store });
const computer = () => syncOnce(pc, { device: 'pc', peer: 'android', store });

oldPhone.db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل','')").run();
oldPhone.db.prepare(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total,
  status, received_at) VALUES (8,'DV-0008',8,1,'x689','شاشة',20000,20000,'ready','2026-12-28T10:00:00.000Z')`).run();
oldPhone.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 8000, '2026-12-28T11:00:00.000Z')").run();
await asOld();
await computer();
check('the computer holds the old phone’s payment', (await pc.get<{ n: number }>('SELECT COUNT(*) AS n FROM repair_payments'))!.n === 1);

// The reinstall: a brand new database, a new journal, the same shop and the same peer name.
const oldInstance = (await ph1.get<{ instance: string }>('SELECT instance FROM sync_state WHERE id = 1'))!.instance;
const newInstance = (await ph2.get<{ instance: string }>('SELECT instance FROM sync_state WHERE id = 1'))!.instance;
check('the reinstall is a different installation', oldInstance !== newInstance, `${oldInstance?.slice(0, 8)} vs ${newInstance?.slice(0, 8)}`);

// Work done on the reinstalled phone (it has its own customer row; identities travel, local ids do not).
newPhone.db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل','')").run();
newPhone.db.prepare(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total,
  status, received_at) VALUES (9,'DV-0009',9,1,'x689','بطارية',15000,15000,'ready','2026-12-29T09:00:00.000Z')`).run();
await asNew();
await computer();
const repairs = (await pc.get<{ n: number }>('SELECT COUNT(*) AS n FROM repairs'))!.n;
check('the reinstalled phone’s new work reaches the computer', repairs === 2, `${repairs} repair(s)`);
check('and the computer did not lose what it already held',
  (await pc.get<{ n: number }>('SELECT COUNT(*) AS n FROM repair_payments'))!.n === 1);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
