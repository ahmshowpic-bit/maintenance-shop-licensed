/**
 * The journal is written by triggers that stay silent while `applying` is up, so a process killed in the middle of an
 * apply leaves a window in which rows are recorded with NO journal entry. Nothing else carries a local row — the
 * computer publishes snapshots, the phone only ever sends its journal — so those rows are invisible on the other device
 * for ever, and no screen disagrees: this is how a quick job made on 18/12 never reached the computer.
 *
 * Two things are proved here:
 *   1. a flag left at 1 by a killed run is cleared at the next start (and its age is a recorded fact, not a guess), the
 *      rows recorded while it was up are journaled again by the sweep, and they land on the other side with nobody
 *      pressing anything;
 *   2. a row edited while the flag was stuck is reconciled by the sweep EXACTLY once — not twice, and never again once
 *      the other device has it.
 * Run from the repo root: node --import tsx tests/sync_journal_repair_smoke.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, MERGE_ORDER, snapshotOf, type MergeBundle } from '../backend/src/core/sync/merge';
import { withJournalPaused, pendingChanges, journalWindow } from '../backend/src/core/database/changeLog';
import { guardJournalWindow, resetJournalWindow } from '../backend/src/core/sync/instance';
import { applyPacket, buildPacket } from '../backend/src/core/sync/transport';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-journal-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const openDb = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };
const dump = (db: Database.Database, from: string): MergeBundle => {
  const rows: MergeBundle['rows'] = {};
  for (const t of MERGE_ORDER) {
    rows[t] = (db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[]).map((row) => {
      const uid = db.prepare('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?').get(t, Number(row.id)) as { uid: string } | undefined;
      return { ...row, __uid: uid?.uid ?? null, __author: from, __seq: Number(row.id) };
    });
  }
  return { from, rows };
};

const PHONE = openDb('phone.db'); const PC = openDb('pc.db');
const phone = new NodeADb(PHONE.db); const pc = new NodeADb(PC.db);

/** Everything on this device is already on the other one: the slate the crash starts from. */
const settle = async (db: Database.Database, adb: NodeADb) => {
  db.prepare("UPDATE change_log SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), acked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE sent_at IS NULL OR acked_at IS NULL").run();
  for (const t of MERGE_ORDER) {
    for (const row of db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[]) {
      db.prepare(`INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot`)
        .run(t, Number(row.id), snapshotOf(row, t));
    }
  }
  await adb.all('SELECT 1 AS x');
};
const pendingFor = (db: Database.Database, tbl: string, rowId: number) =>
  (db.prepare('SELECT COUNT(*) AS n FROM change_log WHERE tbl = ? AND row_id = ? AND superseded_at IS NULL').get(tbl, rowId) as { n: number }).n;
const allPending = (db: Database.Database) =>
  (db.prepare('SELECT COUNT(*) AS n FROM change_log WHERE superseded_at IS NULL AND (sent_at IS NULL OR acked_at IS NULL)').get() as { n: number }).n;

// ── the starting point: one repair both devices agree on ───────────────────────────────────────────────────────────
PHONE.db.prepare("INSERT INTO customers (name) VALUES ('عميل')").run();
PHONE.db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,20000,20000,'in_repair')").run();
await applyMergeBundle(pc, dump(PHONE.db, 'phone'));
await settle(PHONE.db, phone); await settle(PC.db, pc);
check('the starting point is quiet: nothing pending on either side', allPending(PHONE.db) === 0 && allPending(PC.db) === 0,
  `${allPending(PHONE.db)} / ${allPending(PC.db)}`);
const firstId = (PHONE.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0001'").get() as { id: number }).id;

// ── 1. the process dies in the middle of an apply ─────────────────────────────────────────────────────────────────
const diedAt = new Date(Date.now() - 10 * 60_000).toISOString();          // the run that raised the flag is long gone
PHONE.db.prepare("UPDATE sync_state SET applying = 1, since = ? WHERE id = 1").run(diedAt);

// while the flag is up he records a quick job — the row this whole investigation is about — and edits the older repair
PHONE.db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, labor_cost, total, status) VALUES (2,'DV-0002',1,5000,5000,'in_repair')").run();
PHONE.db.prepare("UPDATE repairs SET status = 'ready' WHERE id = ?").run(firstId);
const quickId = (PHONE.db.prepare("SELECT id FROM repairs WHERE device_code = 'DV-0002'").get() as { id: number }).id;
check('the loss is reproduced: both rows exist on the phone and the journal says nothing about them',
  allPending(PHONE.db) === 0 && pendingFor(PHONE.db, 'repairs', quickId) === 0 && pendingFor(PHONE.db, 'repairs', firstId) === 1);

// ── 2. the next start: the flag is seen with its age, cleared, and the window swept ───────────────────────────────
const seen = await journalWindow(phone);
check('the next start SEES the stuck flag and when it was raised', seen.applying && seen.since === diedAt, JSON.stringify(seen));
const cleared = await resetJournalWindow(phone);
check('the flag is cleared before anything else runs', cleared === 1 && (await journalWindow(phone)).applying === false, `cleared ${cleared}`);
const swept = await (await import('../backend/src/core/sync/merge')).sweepUnjournaled(phone);
check('the sweep journals both rows recorded while it was up', swept.journaled === 2, JSON.stringify(swept));
check('the quick job has a pending entry now', pendingFor(PHONE.db, 'repairs', quickId) >= 1, `${pendingFor(PHONE.db, 'repairs', quickId)}`);
const pendingNow = await pendingChanges(phone, 500);
check('the edit is pending too', pendingNow.some((e) => e.tbl === 'repairs' && e.rowId === firstId && e.op === 'update'), JSON.stringify(pendingNow.map((e) => `${e.tbl}:${e.rowId}:${e.op}`)));
check('the sweep names itself as the author, so a repair is not read as his own hand', pendingNow.every((e) => e.actor === 'sync-sweep'));

// ── 3. nobody presses anything: the packet is built and the other side receives it ────────────────────────────────
const packet = await buildPacket(phone, 'DV-phone');
check('a packet exists for the next exchange', !!packet && Object.keys(packet.rows).length > 0,
  packet ? Object.entries(packet.rows).map(([t, rs]) => `${t}:${rs?.length ?? 0}`).join(',') : 'null');
if (packet) await applyPacket(pc, packet);
check('the quick job reaches the computer without anyone pressing anything',
  (PC.db.prepare("SELECT COUNT(*) AS n FROM repairs WHERE device_code = 'DV-0002'").get() as { n: number }).n === 1);
check('and the edit made during the dead window is there too',
  (PC.db.prepare("SELECT status FROM repairs WHERE device_code = 'DV-0001'").get() as { status: string }).status === 'ready');

// ── 4. exactly once: the same row is never journaled twice ────────────────────────────────────────────────────────
await settle(PHONE.db, phone);
const before = pendingFor(PHONE.db, 'repairs', quickId);
const again = await (await import('../backend/src/core/sync/merge')).sweepUnjournaled(phone);
check('a second sweep on a settled device journals nothing', again.journaled === 0, JSON.stringify(again));
check('and the quick job still carries exactly one entry, not two', pendingFor(PHONE.db, 'repairs', quickId) === before && before === 1, `${before} → ${pendingFor(PHONE.db, 'repairs', quickId)}`);

// a row edited while stuck, swept twice, sent, then swept again: one entry in total
PHONE.db.prepare("UPDATE sync_state SET applying = 1, since = ? WHERE id = 1").run(new Date(Date.now() - 10 * 60_000).toISOString());
PHONE.db.prepare("UPDATE repairs SET labor_cost = 6000, total = 6000 WHERE id = ?").run(quickId);
const e1 = await (await import('../backend/src/core/sync/merge')).sweepUnjournaled(phone);
const e2 = await (await import('../backend/src/core/sync/merge')).sweepUnjournaled(phone);
check('an edit made during a dead window is reconciled by the sweep once', e1.journaled === 1 && e2.journaled === 0, `${e1.journaled} then ${e2.journaled}`);
check('and it is a single pending update, not a pile', pendingFor(PHONE.db, 'repairs', quickId) === 2 /* the insert above + this one */, `${pendingFor(PHONE.db, 'repairs', quickId)}`);
await settle(PHONE.db, phone);
const e3 = await (await import('../backend/src/core/sync/merge')).sweepUnjournaled(phone);
check('after the other device has it, the sweep leaves it alone for ever', e3.journaled === 0 && pendingFor(PHONE.db, 'repairs', quickId) === 2, JSON.stringify(e3));

// ── 5. the flag can never silence a session again ────────────────────────────────────────────────────────────────
PHONE.db.prepare("UPDATE sync_state SET applying = 1, since = ? WHERE id = 1").run(new Date(Date.now() - 10 * 60_000).toISOString());
PHONE.db.prepare("UPDATE repairs SET total = 7000, labor_cost = 7000 WHERE id = ?").run(quickId);
const guarded = await guardJournalWindow(phone);
check('the exchange guard clears a stale window and journals what it hid', guarded.cleared && guarded.journaled === 1, JSON.stringify(guarded));
const fresh = new Date().toISOString();
PHONE.db.prepare("UPDATE sync_state SET applying = 1, since = ? WHERE id = 1").run(fresh);
const notStale = await guardJournalWindow(phone, 60_000);
check('a window raised moments ago is left to the run that raised it', !notStale.cleared && (await journalWindow(phone)).applying, JSON.stringify(notStale));
let insidePause = { cleared: true } as Awaited<ReturnType<typeof guardJournalWindow>>;
await withJournalPaused(phone, async () => { insidePause = await guardJournalWindow(phone, 0); });
check('and a pause that IS in flight is never treated as stuck', !insidePause.cleared, JSON.stringify(insidePause));
PHONE.db.prepare('UPDATE sync_state SET applying = 0, since = NULL WHERE id = 1').run();

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
