// Run: npx tsx tests/sync_delete_notice_smoke.ts — a delete is a tombstone, never a question.
//
// (The file name is older than the rule. The notice workflow it was written for is gone: since his rule that every edit
// travels with its time, a delete is applied on the other device, and an older copy cannot bring the row back.)
//
// Seen live: a customer and a repair deleted on the phone came back on the phone as «فيه حاجتين اتغيروا على الجهازين»
// with the field `deleted_at`, because the computer still carried the row and the merge compared content before it
// looked at the delete. Deleting is a decision; the other device is told, and it answers.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';
import { openConflicts, openNotices } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-del-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };

const setup = async () => {
  const ph = open(`ph${Math.random()}.db`); const pc = open(`pc${Math.random()}.db`); const store = memoryStore();
  const phone = () => syncOnce(ph.adb, { device: 'android', peer: 'pc', store });
  const computer = () => syncOnce(pc.adb, { device: 'pc', peer: 'android', store });
  const both = async () => { await phone(); await computer(); await phone(); await computer(); };
  ph.db.prepare("INSERT INTO customers (name, phone) VALUES ('جوزيف','0111')").run();
  ph.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, code_prefix, customer_id, labor_cost, total, status, problem) VALUES (1,'DV-0172',172,'MB',1,50000,50000,'in_repair','شاشة')").run();
  await both();
  return { ph, pc, phone, computer, both };
};
const del = (db: any, tbl: string, id: number) => db.prepare(`UPDATE ${tbl} SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).run(id);
const alive = (db: any, tbl: string, id = 1) => (db.prepare(`SELECT deleted_at FROM ${tbl} WHERE id = ?`).get(id) as { deleted_at: string | null }).deleted_at === null;

// ---- 1. the phone deletes a repair and a customer; the computer is told, and asks nothing
{
  const s = await setup();
  del(s.ph.db, 'repairs', 1);
  del(s.ph.db, 'customers', 1);
  await s.both();
  const notices = await openNotices(s.pc.adb);
  const conflicts = await openConflicts(s.pc.adb);
  // The notice workflow is gone: a delete travels as a tombstone with its own time and is APPLIED on the other device, not
  // asked about. A question here was the thing that made him answer «شيلها من عندي كمان» for his own delete.
  check('the deleted repair is gone on the computer too', !alive(s.pc.db, 'repairs'));
  check('and so is the customer', !alive(s.pc.db, 'customers'));
  check('no notice and no question is raised for a delete', notices.length === 0 && conflicts.length === 0,
    `${notices.map((n) => n.tbl).join(',') || 'no notices'} / ${conflicts.map((c) => `${c.tbl}:${c.reason}`).join(',') || 'no questions'}`);
}

// ---- 2. the case he saw: the computer still carries the row and sends it while the phone has deleted it
{
  const s = await setup();
  del(s.ph.db, 'repairs', 1);
  await s.phone();                                   // the delete is on its way to the computer
  await s.computer();                                // the computer notes it and keeps its own row
  s.pc.db.prepare("UPDATE repairs SET status = 'ready' WHERE id = 1").run();   // the computer changes the row it still has
  await s.computer();                                // and sends it
  await s.phone();
  const conflicts = await openConflicts(s.ph.adb);
  check('an incoming copy of a row deleted here is not a question', conflicts.length === 0, conflicts.map((c) => `${c.tbl}:${c.reason}:${c.fields.map((f) => f.column).join('/')}`).join(' | ') || 'none');
  check('and the row stays deleted here', !alive(s.ph.db, 'repairs'));
  check('no question ever carries deleted_at as a field', conflicts.every((c) => c.fields.every((f) => f.column !== 'deleted_at')));
}

// ---- 3. both deleted: nothing to say
{
  const s = await setup();
  del(s.ph.db, 'repairs', 1);
  del(s.pc.db, 'repairs', 1);
  await s.both();
  check('a row deleted on both devices raises no notice and no question', (await openNotices(s.ph.adb)).length === 0 && (await openConflicts(s.ph.adb)).length === 0 && (await openNotices(s.pc.adb)).length === 0 && (await openConflicts(s.pc.adb)).length === 0);
}

// ---- 4. a real two-sided edit still asks (this fix must not swallow edits)
{
  const s = await setup();
  s.ph.db.prepare("UPDATE repairs SET notes = 'من الموبايل' WHERE id = 1").run();
  s.pc.db.prepare("UPDATE repairs SET status = 'ready' WHERE id = 1").run();
  await s.both();
  const conflicts = await openConflicts(s.ph.adb);
  check('an edit on both sides is still a question', conflicts.length === 1 && conflicts[0]!.fields.some((f) => f.column === 'notes' || f.column === 'status'), conflicts.map((c) => c.fields.map((f) => f.column).join('/')).join(' | ') || 'none');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
