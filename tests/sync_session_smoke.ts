// Run: npx tsx tests/sync_session_smoke.ts — his actual session, end to end, on two real databases and one real Drive
// folder, in the order it happened to him. Every step asserts what each side shows and prints the values it saw.
//
// This is the test the earlier suites should have been: they each proved one mechanism, and the combination still
// reached him broken. Nothing here is a unit: real migrations, the real merge, the real transport, one folder.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce } from '../backend/src/core/sync/transport';
import { openConflicts, openNotices } from '../backend/src/core/sync/conflicts';
import { displayDeviceCode } from '../shared/deviceCode';
import { DriveFolder } from './harness/drive-folder';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, actual: string) => { console.log(`${c ? 'PASS' : 'FAIL'} ${n} — ${actual}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-session-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };

const phone = open('phone.db'); const pc = open('pc.db');
const folder = new DriveFolder(); const store = folder.store();
const exchange = (side: typeof phone, device: 'android' | 'pc') =>
  syncOnce(side.adb, { device, peer: device === 'pc' ? 'android' : 'pc', store });
const round = async () => { await exchange(phone, 'android'); await exchange(pc, 'pc'); await exchange(phone, 'android'); await exchange(pc, 'pc'); };

const count = (db: Database.Database, sql: string, ...p: unknown[]) => (db.prepare(sql).get(...p) as { n: number }).n;
const codes = (db: Database.Database) => (db.prepare('SELECT device_code, code_prefix, code_number FROM repairs WHERE deleted_at IS NULL ORDER BY id').all() as Array<{ device_code: string; code_prefix: string | null; code_number: number | null }>)
  .map((r) => displayDeviceCode(r.device_code, r.code_prefix, r.code_number)).join(', ');
const names = (db: Database.Database) => (db.prepare('SELECT name FROM customers WHERE deleted_at IS NULL ORDER BY id').all() as Array<{ name: string }>).map((r) => r.name).join(', ');
const questions = async (side: typeof phone) => (await openConflicts(side.adb));
const notices = async (side: typeof phone) => (await openNotices(side.adb));

// ============================================================ 1. he works on both machines before they ever exchange
phone.db.prepare("INSERT INTO customers (name, phone) VALUES ('جوزيف','0111')").run();
phone.db.prepare("INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, labor_cost, total, status, problem) VALUES (1,'DV-0172','MB',172,1,50000,50000,'in_repair','شاشة A51')").run();
pc.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمود عبدالمالك','01110173154')").run();
pc.db.prepare("INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, labor_cost, total, status, problem) VALUES (1,'DV-0173','PC',173,1,60000,60000,'in_repair','شاشة A51')").run();
check('1 the two machines each hold their own repair before any exchange',
  count(phone.db, 'SELECT COUNT(*) n FROM repairs') === 1 && count(pc.db, 'SELECT COUNT(*) n FROM repairs') === 1,
  `phone=${count(phone.db, 'SELECT COUNT(*) n FROM repairs')} pc=${count(pc.db, 'SELECT COUNT(*) n FROM repairs')}`);

// ============================================================ 2. the first exchange, and what it does with two of everything
await round();
const phoneRepairs = count(phone.db, 'SELECT COUNT(*) n FROM repairs WHERE deleted_at IS NULL');
const pcRepairs = count(pc.db, 'SELECT COUNT(*) n FROM repairs WHERE deleted_at IS NULL');
const phoneCustomers = count(phone.db, 'SELECT COUNT(*) n FROM customers WHERE deleted_at IS NULL');
const pcCustomers = count(pc.db, 'SELECT COUNT(*) n FROM customers WHERE deleted_at IS NULL');
check('2 both repairs reach both machines', phoneRepairs === 2 && pcRepairs === 2, `phone=${phoneRepairs} pc=${pcRepairs}`);
check('2 both customers reach both machines', phoneCustomers === 2 && pcCustomers === 2, `phone=${phoneCustomers} (${names(phone.db)}) pc=${pcCustomers} (${names(pc.db)})`);
const sortedCodes = (db: Database.Database) => codes(db).split(', ').sort().join(', ');
check('2 the two repairs keep their own codes, one each, and do not merge', sortedCodes(phone.db) === sortedCodes(pc.db) && sortedCodes(pc.db) === 'MB-0172, PC-0173', `phone=[${codes(phone.db)}] pc=[${codes(pc.db)}]`);
check('2 nothing is asked and nothing is noticed just from creating', (await questions(phone)).length === 0 && (await questions(pc)).length === 0 && (await notices(phone)).length === 0 && (await notices(pc)).length === 0, `questions=${(await questions(pc)).length} notices=${(await notices(pc)).length}`);

// ============================================================ 3. he deletes a customer and a repair on the phone
phone.db.prepare("UPDATE repairs SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE code_number = 172").run();
phone.db.prepare("UPDATE customers SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE name = 'جوزيف'").run();
await round();
const pcNotices = await notices(pc);
const pcQuestions = await questions(pc);
check('3 the computer is TOLD about the deleted repair', pcNotices.some((n) => n.tbl === 'repairs'), pcNotices.map((n) => `${n.tbl}:${n.label}`).join(', ') || 'none');
check('3 and about the deleted customer', pcNotices.some((n) => n.tbl === 'customers'), pcNotices.map((n) => `${n.tbl}:${n.label}`).join(', ') || 'none');
check('3 the computer asks NO question about a delete', pcQuestions.length === 0, pcQuestions.map((c) => `${c.tbl}:${c.reason}:${c.fields.map((f) => f.column).join('/')}`).join(' | ') || 'none');
check('3 the computer keeps its own rows until he answers', count(pc.db, "SELECT COUNT(*) n FROM repairs WHERE deleted_at IS NULL") === 2, `pc alive repairs=${count(pc.db, 'SELECT COUNT(*) n FROM repairs WHERE deleted_at IS NULL')}`);
check('3 the phone itself asks nothing about its own delete', (await questions(phone)).length === 0, (await questions(phone)).map((c) => `${c.tbl}:${c.fields.map((f) => f.column).join('/')}`).join(' | ') || 'none');

// ============================================================ 4. the phone edits, then the computer changes the status
phone.db.prepare("UPDATE repairs SET notes = 'من الموبايل' WHERE code_number = 173").run();
await round();
const applied = (pc.db.prepare("SELECT notes FROM repairs WHERE code_number = 173").get() as { notes: string | null }).notes;
check('4 the phone edit reached the computer', applied === 'من الموبايل', String(applied));
pc.db.prepare("UPDATE repairs SET status = 'ready' WHERE code_number = 173").run();
await round();
const phoneStatus = (phone.db.prepare('SELECT status FROM repairs WHERE code_number = 173').get() as { status: string }).status;
check('4 the computer status change APPLIES on the phone', phoneStatus === 'ready', phoneStatus);
check('4 and asks nothing', (await questions(phone)).length === 0, (await questions(phone)).map((c) => `${c.tbl}:${c.reason}`).join(' | ') || 'none');

// ============================================================ 5. the same field on both sides: that must ask
phone.db.prepare("UPDATE repairs SET notes = 'ملاحظة الموبايل' WHERE code_number = 173").run();
pc.db.prepare("UPDATE repairs SET notes = 'ملاحظة الكومبيوتر' WHERE code_number = 173").run();
await round();
const qPhone = await questions(phone);
const qPc = await questions(pc);
const fields = qPhone.flatMap((c) => c.fields.map((f) => f.column));
const INTERNAL = new Set(['deleted_at', 'created_at', 'updated_at', 'updated_by', 'device_code', 'repair_number', 'code_number', 'code_prefix', 'snapshot']);
check('5 the same field changed on both sides DOES ask', qPhone.length === 1 && fields.includes('notes'), `phone questions=${qPhone.length} fields=[${fields.join(', ')}] pc questions=${qPc.length}`);
check('5 no internal column is ever offered as a choice', fields.every((f) => !INTERNAL.has(f)), `[${fields.join(', ')}]`);
const rawIso = qPhone.flatMap((c) => c.fields).filter((f) => typeof f.local === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(f.local) && !/_at$/.test(f.column));
check('5 no raw timestamp is offered as a value', rawIso.length === 0, rawIso.map((f) => `${f.column}=${String(f.local)}`).join(', ') || 'none');
// the real question, saved so the screen proof renders exactly this and not a hand-written fixture
fs.mkdirSync(path.join(process.cwd(), 'shots'), { recursive: true });
fs.writeFileSync(path.join(process.cwd(), 'shots', 'sync-session-conflicts.json'), JSON.stringify({ success: true, data: qPhone }, null, 1));

// ============================================================ 6. two more exchanges with nothing new: both sides stay quiet
const before = { phone: count(phone.db, 'SELECT COUNT(*) n FROM repairs'), pc: count(pc.db, 'SELECT COUNT(*) n FROM repairs') };
const quiet: string[] = [];
for (let i = 0; i < 2; i++) {
  const a = await exchange(phone, 'android'); const b = await exchange(pc, 'pc');
  quiet.push(`phone sent ${a.sent} received ${(a.applied?.inserted ? Object.values(a.applied.inserted).reduce((s, n) => s + n, 0) : 0)} | pc sent ${b.sent} received ${(b.applied?.inserted ? Object.values(b.applied.inserted).reduce((s, n) => s + n, 0) : 0)}`);
}
check('6 nothing new travels on the next two exchanges', quiet.every((q) => q.includes('sent 0')), quiet.join(' · '));
check('6 nothing changed underneath', count(phone.db, 'SELECT COUNT(*) n FROM repairs') === before.phone && count(pc.db, 'SELECT COUNT(*) n FROM repairs') === before.pc, `phone=${count(phone.db, 'SELECT COUNT(*) n FROM repairs')} pc=${count(pc.db, 'SELECT COUNT(*) n FROM repairs')}`);
check('6 and the one open question is still exactly one, not duplicated', (await questions(phone)).length === 1 && (await questions(pc)).length === 1, `phone=${(await questions(phone)).length} pc=${(await questions(pc)).length}`);
check('6 the folder holds only the four sync files', folder.size === 4, `${folder.size} files`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
