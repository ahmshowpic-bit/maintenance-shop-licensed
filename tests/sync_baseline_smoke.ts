// Run: npx tsx tests/sync_baseline_smoke.ts — the baseline that decides "did this row change here since we last agreed?".
//
// The defect this covers: a repair created and then edited on the phone, and a status change made on the PC afterwards,
// used to arrive and be held as a question instead of applied, because the phone's baseline was one local edit stale.
// The other device now says which rows it actually applied, and the sender moves its baseline up for exactly those.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore, type PacketStore } from '../backend/src/core/sync/transport';
import { openConflicts, resolveConflict } from '../backend/src/core/sync/conflicts';
import { openReview } from '../backend/src/core/sync/merge';
import { snapshotOf, type Row } from '../backend/src/core/sync/merge';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-baseline-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');

interface Side { db: ReturnType<typeof openDatabase>['db']; adb: NodeADb }
const mk = (name: string): Side => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return { db: o.db, adb: new NodeADb(o.db) };
};
type Store = PacketStore & { files: Record<string, string> };
const pair = (name: string) => {
  const ph = mk(`${name}-phone.db`); const pc = mk(`${name}-pc.db`); const store = memoryStore() as Store;
  const run = (side: Side, device: 'android' | 'pc') => syncOnce(side.adb, { device, peer: device === 'pc' ? 'android' : 'pc', store });
  const phone = () => run(ph, 'android'); const computer = () => run(pc, 'pc');
  const converge = async () => { await phone(); await computer(); await phone(); await computer(); };
  const newRepair = (side: Side) => {
    side.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','0100')").run();
    side.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, problem) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair','شاشة')").run();
  };
  const status = (side: Side) => (side.db.prepare('SELECT status FROM repairs WHERE id = 1').get() as { status: string }).status;
  const baseline = (side: Side): string | null => {
    const row = side.db.prepare('SELECT * FROM repairs WHERE id = 1').get() as Row | undefined;
    const stored = side.db.prepare('SELECT snapshot FROM sync_row WHERE tbl = ? AND local_id = ?').get('repairs', 1) as { snapshot: string } | undefined;
    return row && stored ? (stored.snapshot === snapshotOf(row) ? 'current' : 'stale') : null;
  };
  return { ph, pc, store, phone, computer, converge, newRepair, status, baseline };
};

// ---- A. the reported sequence: create on the phone, edit on the phone, then change the status on the PC
{
  const p = pair('a');
  p.newRepair(p.ph);
  await p.converge();
  check('A: after the first exchange both sides agree', p.status(p.ph) === 'in_repair' && p.status(p.pc) === 'in_repair');
  p.ph.db.prepare("UPDATE repairs SET notes = 'من الموبايل' WHERE id = 1").run();
  await p.phone(); await p.computer(); await p.phone();
  check('A: the phone sent its edit and the PC took it', (p.pc.db.prepare('SELECT notes FROM repairs WHERE id = 1').get() as { notes: string }).notes === 'من الموبايل');
  check('A: the phone baseline moved up to what both sides now agree on', p.baseline(p.ph) === 'current', String(p.baseline(p.ph)));
  p.pc.db.prepare("UPDATE repairs SET status = 'ready' WHERE id = 1").run();
  await p.computer(); await p.phone();
  const q = await openConflicts(p.ph.adb);
  check('A: the status change from the PC is APPLIED on the phone', p.status(p.ph) === 'ready', p.status(p.ph));
  check('A: and it asks nothing', q.length === 0, q.map((c) => c.reason).join(',') || 'none');
  check('A: the PC keeps its own status', p.status(p.pc) === 'ready');
}

// ---- B. two-sided DIFFERENT-field edits both apply (protocol 2; this used to ask a whole-row question)
{
  const p = pair('b');
  p.newRepair(p.ph);
  await p.converge();
  p.ph.db.prepare("UPDATE repairs SET notes = 'من الموبايل' WHERE id = 1").run();
  p.pc.db.prepare("UPDATE repairs SET status = 'ready' WHERE id = 1").run();
  await p.phone(); await p.computer(); await p.phone(); await p.computer();
  const notes = (side: Side) => (side.db.prepare('SELECT notes FROM repairs WHERE id = 1').get() as { notes: string | null }).notes;
  check('B: the PC status applied on the phone', p.status(p.ph) === 'ready', p.status(p.ph));
  check('B: the phone note applied on the PC', notes(p.pc) === 'من الموبايل', String(notes(p.pc)));
  check('B: and neither side lost its own edit', notes(p.ph) === 'من الموبايل' && p.status(p.pc) === 'ready');
  check('B: no question and no review entry for different fields',
    (await openConflicts(p.ph.adb)).length === 0 && (await openConflicts(p.pc.adb)).length === 0
    && (await openReview(p.ph.adb)).length === 0 && (await openReview(p.pc.adb)).length === 0);
}

// ---- B2. the same field changed on both devices: the merge never picks a side, it asks, and his value stays until he answers
{
  const p = pair('b2');
  p.newRepair(p.ph);
  await p.converge();
  p.ph.db.prepare("UPDATE repairs SET notes = 'ملاحظة الموبايل' WHERE id = 1").run();
  p.pc.db.prepare("UPDATE repairs SET notes = 'ملاحظة الكومبيوتر' WHERE id = 1").run();
  await p.phone(); await p.computer(); await p.phone(); await p.computer();
  const notes = (side: Side) => (side.db.prepare('SELECT notes FROM repairs WHERE id = 1').get() as { notes: string | null }).notes;
  check('B2: neither device replaces the other side edit behind his back', notes(p.ph) === 'ملاحظة الموبايل' && notes(p.pc) === 'ملاحظة الكومبيوتر',
    `phone=${notes(p.ph)} pc=${notes(p.pc)}`);
  const pcQ = await openConflicts(p.pc.adb);
  check('B2: a question is filed, carrying both versions', pcQ.length === 1
    && pcQ[0].fields.some((f) => f.column === 'notes' && f.local === 'ملاحظة الكومبيوتر' && f.remote === 'ملاحظة الموبايل'),
    JSON.stringify(pcQ.map((q) => q.fields)));
  if (pcQ[0]) await resolveConflict(p.pc.adb, pcQ[0].id, 'remote');   // he answers on the computer: take the phone's version
  await p.phone(); await p.computer(); await p.phone(); await p.computer();
  check('B2: his answer puts one value on both devices', notes(p.ph) === 'ملاحظة الموبايل' && notes(p.pc) === 'ملاحظة الموبايل',
    `phone=${notes(p.ph)} pc=${notes(p.pc)}`);
  check('B2: and no question is left open on either side',
    (await openConflicts(p.ph.adb)).length === 0 && (await openConflicts(p.pc.adb)).length === 0,
    `phone=${(await openConflicts(p.ph.adb)).length} pc=${(await openConflicts(p.pc.adb)).length}`);
}

// ---- C. an ack from a build without `held` behaves exactly as today
{
  const p = pair('c');
  p.newRepair(p.ph);
  await p.converge();
  p.ph.db.prepare("UPDATE repairs SET notes = 'من الموبايل' WHERE id = 1").run();
  await p.phone(); await p.computer();
  const ackFile = Object.keys(p.store.files).find((k) => k.includes('ack-android'));
  check('C: the ack file exists', !!ackFile, String(ackFile));
  const old = JSON.parse(p.store.files[ackFile!]!) as Record<string, unknown>;
  delete old.held;                                  // exactly what an older build writes
  p.store.files[ackFile!] = JSON.stringify(old);
  await p.phone();
  check('C: with an old ack the baseline does not move (today’s behaviour)', p.baseline(p.ph) === 'stale', String(p.baseline(p.ph)));
  p.pc.db.prepare("UPDATE repairs SET status = 'ready' WHERE id = 1").run();
  await p.computer(); await p.phone();
  const q = await openConflicts(p.ph.adb);
  // A stale baseline alone is no reason to ask: the PC read the phone's note and built its status change on top of it, so
  // the phone's own edit is inside the version arriving and nothing of the phone's can be lost. B above is the guard that
  // a real two-sided disagreement still asks.
  check('C: a change built on our own edit is applied, not asked about', p.status(p.ph) === 'ready' && q.length === 0, `${p.status(p.ph)} / ${q.map((c) => c.reason).join(',') || 'none'}`);
}

// ---- D. a row with something still waiting to be sent is never re-baselined
{
  const p = pair('d');
  p.newRepair(p.ph);
  await p.converge();
  p.ph.db.prepare("UPDATE repairs SET notes = 'اول' WHERE id = 1").run();
  await p.phone();                       // the first edit is in the packet
  p.ph.db.prepare("UPDATE repairs SET notes = 'تاني' WHERE id = 1").run();   // a second edit, still unsent
  await p.computer();                    // the PC applies the first and acks it
  await p.phone();                       // the ack arrives while a newer entry is still pending
  check('D: an unsent edit keeps the baseline where it was', p.baseline(p.ph) === 'stale', String(p.baseline(p.ph)));
  const pending = (p.ph.db.prepare('SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL').get() as { n: number }).n;
  check('D: the newer edit is still pending, not swallowed', pending >= 1, `${pending} pending`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
