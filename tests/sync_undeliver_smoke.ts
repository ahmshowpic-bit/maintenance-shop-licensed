// Run: npx tsx tests/sync_undeliver_smoke.ts — a delivery is never undone, and an exchange never fails over it.
// His DV-0167 card offers two choices side by side. «خد قيمة الكومبيوتر» is the safe one; «احتفظ بقيمة الموبايل» used to be
// accepted on the phone and then break the computer's exchange, because the computer cannot clear delivered_at. Now the
// answer that would undo a delivery is refused where he taps it, with a message, and the computer keeps its delivery and
// its money if an older phone ever sends one anyway.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';
import { openConflicts, resolveConflict } from '../backend/src/core/sync/conflicts';
import { applyMergeBundle, bundleFrom } from '../backend/src/core/sync/merge';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'undeliver-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };

const ph = open('ph.db'); const pc = open('pc.db');
const store = memoryStore();
const phone = () => syncOnce(ph.adb, { device: 'android', peer: 'pc', store });
const computer = () => syncOnce(pc.adb, { device: 'pc', peer: 'android', store });
const shape = (db: typeof ph.db) => {
  const r = db.prepare('SELECT status, delivered_at FROM repairs WHERE id = 1').get() as { status: string; delivered_at: string | null };
  const f = db.prepare('SELECT remaining FROM v_repair_financials WHERE repair_id = 1').get() as { remaining: number } | undefined;
  const pays = (db.prepare('SELECT COUNT(*) AS n FROM repair_payments WHERE repair_id = 1 AND deleted_at IS NULL').get() as { n: number }).n;
  return { status: r.status, deliveredAt: r.delivered_at, remaining: f ? f.remaining : null, pays };
};

ph.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387')").run();
ph.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (167,'DV-0167',167,1,'X626B','بطارية',75000,75000,'in_repair','2026-12-14T09:00:00.000Z')").run();
await phone(); await computer();
ph.db.prepare("UPDATE repairs SET notes = 'اتصل قبل الظهر' WHERE id = 1").run();
pc.db.prepare("UPDATE repairs SET status = 'delivered' WHERE id = 1").run();
pc.db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 75000, '2026-12-16T20:00:00.000Z')").run();
await computer();
await phone();
const q = (await openConflicts(ph.adb)).find((c) => c.tbl === 'repairs' && c.localId === 1);
check('the question is on the phone naming that repair', !!q, q ? `#${q.id} ${q.reason}` : 'none');

// his own version would undo a delivery the computer already made: refused, and the question stays where it is
let refused = '';
try { if (q) await resolveConflict(ph.adb, q.id, 'local'); } catch (e) { refused = String((e as Error).message); }
check('keeping the phone version is refused, because the computer already delivered it', refused === 'DELIVERED_ELSEWHERE', refused || 'no error');
check('and the question is still open, not swallowed', (await openConflicts(ph.adb)).some((c) => c.id === q?.id));
check('the phone is untouched by the refused answer', shape(ph.db).status === 'in_repair' && shape(ph.db).pays === 0, JSON.stringify(shape(ph.db)));

// the safe answer still works, and the money that was waiting comes with it
if (q) await resolveConflict(ph.adb, q.id, 'remote');
check('taking the computer version shows it delivered with the money once', shape(ph.db).status === 'delivered' && shape(ph.db).pays === 1 && shape(ph.db).remaining === 0, JSON.stringify(shape(ph.db)));

// and if an older phone sends the undelivery anyway, the computer keeps its delivery instead of failing
const phoneSideId = (pc.db.prepare("SELECT remote_id FROM id_map WHERE tbl = 'repairs' ORDER BY remote_id LIMIT 1").get() as { remote_id: number }).remote_id;
const mine = pc.db.prepare('SELECT * FROM repairs WHERE id = 1').get() as Record<string, unknown>;
const undeliver = {
  from: 'old-phone',
  rows: { repairs: [{ ...mine, id: phoneSideId, status: 'in_repair', delivered_at: null, __agreed: 1, __uid: null }] },
};
let threw = '';
let res: Awaited<ReturnType<typeof applyMergeBundle>> | null = null;
try { res = await applyMergeBundle(pc.adb, undeliver as never); } catch (e) { threw = String((e as Error).message); }
check('an undelivery from an older phone does not fail the exchange', threw === '', threw);
check('the computer is still delivered with its money', shape(pc.db).status === 'delivered' && shape(pc.db).pays === 1, JSON.stringify(shape(pc.db)));
check('and the delivery is reported as held, not applied', !!res?.skipped.some((s) => s.why === 'already delivered here'), JSON.stringify({ skipped: res?.skipped ?? [], updated: res?.updated ?? {} }));

// the other direction: answering on the device that holds the delivery cannot clear it either
pc.db.prepare("UPDATE repairs SET notes = 'ملاحظة على الكومبيوتر' WHERE id = 1").run();
await computer(); await phone();
const pq = (await openConflicts(pc.adb)).find((c) => c.tbl === 'repairs' && c.localId === 1);
let refusedThere = '';
try { if (pq) await resolveConflict(pc.adb, pq.id, 'remote'); } catch (e) { refusedThere = String((e as Error).message); }
check('on the computer, taking the phone version cannot undo its own delivery', refusedThere === 'DELIVERY_STANDS' || !pq, refusedThere || 'no question');
check('and the computer is still delivered with its money', shape(pc.db).status === 'delivered' && shape(pc.db).pays === 1, JSON.stringify(shape(pc.db)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
