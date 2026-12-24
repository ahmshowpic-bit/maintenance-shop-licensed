// Run: npx tsx tests/dup_and_questions_smoke.ts — L9 and L12.
// L9: the duplicate scan ran on every read of the list, and the card polls it. It runs once per exchange now, and the list
// only reads what it found.
// L12: the rule is that a question is never dropped. The list shows the newest hundred, the count says how many more there are.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { detectDuplicates, openDuplicates } from '../backend/src/core/sync/duplicates';
import { openConflicts, openConflictCount, CONFLICT_PAGE } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'l9l12-'));
const o = openDatabase({ path: path.join(tmp, 'db.sqlite'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = new NodeADb(o.db);
const n = (sql: string): number => (o.db.prepare(sql).get() as { n: number }).n;

// ---- L9: the list reads what the scan found; it does not scan
o.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','0100')").run();
const addRepair = (num: number): void => {
  o.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status) VALUES (?,?,?,1,'A12','شاشة',50000,50000,'in_repair')")
    .run(num, `DV-${String(num).padStart(4, '0')}`, num);
};
addRepair(1); addRepair(2);
const before = await openDuplicates(db);
check('reading the list does not scan: a new pair is not there until an exchange runs', before.length === 0, JSON.stringify(before));
await detectDuplicates(db);
// Two repairs with the same customer, model and fault are two jobs, not a duplicate: only one identity makes a pair.
check('the scan does not pair two operations that merely look alike', (await openDuplicates(db)).length === 0);
o.db.prepare("INSERT INTO sync_uid_peer (tbl, uid, local_id) SELECT 'repairs', uid, 2 FROM sync_uid WHERE tbl = 'repairs' AND local_id = 1").run();
await detectDuplicates(db);
check('the scan, run once, finds a pair that carries one identity', (await openDuplicates(db)).length === 1);
check('reading again costs nothing and changes nothing', (await openDuplicates(db)).length === 1);
check('the scan index exists', n("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND name = 'ix_repairs_dup_scan'") === 1);

// ---- L12: nothing is dropped; the list is a page and the count is the truth
for (let i = 0; i < CONFLICT_PAGE + 5; i++) {
  o.db.prepare("INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, remote_row) VALUES ('items', ?, 0, 'rejected', '{}')").run(100000 + i);
}
const page = await openConflicts(db);
check('the list is one page', page.length === CONFLICT_PAGE, `${page.length}`);
check('and the count says how many there really are', (await openConflictCount(db)) === CONFLICT_PAGE + 5, `${await openConflictCount(db)}`);
check('so the card can say how many more, and nothing was dropped', n('SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL') === CONFLICT_PAGE + 5);
const ids = page.map((c) => c.id);
check('the page is the NEWEST hundred, and still reads oldest-first inside it',
  ids[0] === 6 && ids[ids.length - 1] === 105 && ids.every((v, i) => i === 0 || v === ids[i - 1] + 1), `${ids[0]}..${ids[ids.length - 1]}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
