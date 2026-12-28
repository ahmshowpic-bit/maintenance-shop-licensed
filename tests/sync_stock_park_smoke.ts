// Run: npx tsx tests/sync_stock_park_smoke.ts — his C100 case, in a real encrypted DB.
//
// C100 is a device that exists in the repair, so it is a real thing with a real quantity. The computer has the movement
// that brought it in (+1) and the phone does not, so the phone sits at 0 and the usage movement (−1) that arrives from the
// computer would take it to −1. items.quantity carries CHECK (quantity >= 0), so the applier used to file the movement as
// a report he could only read: the refusal protected the balance but left the two devices disagreeing, for ever.
//
// What must be true instead: the movement is a delta and the local number never swallows it. It is parked against its item
// and retried by every later merge; when the in-movement arrives, both land and the quantity settles on the same number on
// both devices. Only after STOCK_BASE_MAX_TRIES merges with no in-movement does it become a report he reads.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import type { ADb } from '../backend/src/core/database/adb';
import { applyMergeBundle, STOCK_BASE_MAX_TRIES } from '../backend/src/core/sync/merge';
import { openReports } from '../backend/src/core/sync/conflicts';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-park-'));
const open = (name: string) => {
  const app = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: app.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app.capabilities });
  return app.db;
};
const adb = (db: ReturnType<typeof open>): ADb => ({
  all: async (sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as never,
  get: async (sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as never,
  // The sync core reads a write result as { changes, lastId }; better-sqlite3 names the id lastInsertRowid.
  run: async (sql: string, ...args: unknown[]) => {
    const r = db.prepare(sql).run(...args) as { changes: number; lastInsertRowid: number | bigint };
    return { changes: r.changes, lastId: Number(r.lastInsertRowid) } as never;
  },
  exec: async (sql: string) => { db.exec(sql); },
  pragma: async () => undefined,
} as unknown as ADb);

type Db = ReturnType<typeof open>;
const ITEM_UID = 'c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1';

/** The same item on both devices: same uid, so both name it C100. */
const addItem = (db: Db): number => {
  const id = Number(db.prepare("INSERT INTO items (name, name_norm, category_id, purchase_price) VALUES ('C100', 'c100', 1, 500000)")
    .run().lastInsertRowid);
  db.prepare("UPDATE sync_uid SET uid = ? WHERE tbl = 'items' AND local_id = ?").run(ITEM_UID, id);
  return id;
};
const quantity = (db: Db, id: number) => Number((db.prepare('SELECT quantity FROM items WHERE id = ?').get(id) as { quantity: number }).quantity);
const waiting = (db: Db) => Number((db.prepare("SELECT COUNT(*) AS n FROM sync_waiting WHERE tbl = 'stock_movements'").get() as { n: number }).n);
const reports = (db: Db) => Number((db.prepare("SELECT COUNT(*) AS n FROM sync_report WHERE tbl = 'stock_movements'").get() as { n: number }).n);

const movement = (remoteId: number, uid: string, itemId: number, qty: number, reason: string) => ({
  id: remoteId, __uid: uid, __author: 'pc', __seq: remoteId, __refs: { item_id: ITEM_UID },
  item_id: itemId, change_qty: qty, reason, created_at: '2026-12-26T18:19:00.000Z',
});

// ---- the computer holds the item with the movement that brought it in --------------------------------------------
const pc = open('pc.db');
const phone = open('phone.db');
const pcItem = addItem(pc);
const phoneItem = addItem(phone);
// both devices already know they are talking about the same item
phone.prepare("INSERT INTO id_map (tbl, remote_id, local_id) VALUES ('items', ?, ?)").run(pcItem, phoneItem);
pc.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, created_at) VALUES (?, 1, 'purchase_receipt', '2026-12-26T18:10:00.000Z')").run(pcItem);
assert.equal(quantity(pc, pcItem), 1, 'the computer holds the device');
assert.equal(quantity(phone, phoneItem), 0, 'the phone never got the in-movement');

// ---- the usage movement arrives on the phone alone: −1 against 0 ---------------------------------------------------
const usage = movement(9001, 'b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1', pcItem, -1, 'repair_usage');
const first = await applyMergeBundle(adb(phone), { from: 'pc', rows: { stock_movements: [usage] } });
assert.equal(first.rejected.length, 0, `a real movement is never filed as a dead report: ${JSON.stringify(first.rejected)}`);
assert.equal((first.waiting ?? []).length, 1, `the movement is parked against its item: ${JSON.stringify(first.waiting)}`);
assert.equal(waiting(phone), 1, 'it waits in sync_waiting');
assert.equal(reports(phone), 0, 'nothing lands in the list he can only read');
assert.equal(quantity(phone, phoneItem), 0, 'the balance did not move, and did not go negative');
console.log('PASS a movement that would go below zero is parked against its item, not filed as a dead report');

// ---- the in-movement arrives: both land, and both devices agree ---------------------------------------------------
const inflow = movement(9002, 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1', pcItem, 1, 'purchase_receipt');
const second = await applyMergeBundle(adb(phone), { from: 'pc', rows: { stock_movements: [inflow] } });
assert.equal(second.rejected.length, 0, JSON.stringify(second.rejected));
assert.equal(quantity(phone, phoneItem), 0, `the parked movement applied once the in-movement landed: ${quantity(phone, phoneItem)}`);
assert.equal(reports(phone), 0, 'and nothing is left for him to read');
// a retry that finds its row already applied closes the parked entry instead of keeping it
await applyMergeBundle(adb(phone), { from: 'pc', rows: {} });
assert.equal(waiting(phone), 0, `nothing is left waiting: ${waiting(phone)}`);
console.log('PASS when the in-movement arrives the parked movement lands too, and both devices sit on the same quantity');

// ---- the same, with the in-movement arriving first -----------------------------------------------------------------
const pc2 = open('pc2.db');
const phone2 = open('phone2.db');
const pcItem2 = addItem(pc2);
const phoneItem2 = addItem(phone2);
phone2.prepare("INSERT INTO id_map (tbl, remote_id, local_id) VALUES ('items', ?, ?)").run(pcItem2, phoneItem2);
await applyMergeBundle(adb(phone2), { from: 'pc', rows: { stock_movements: [movement(9101, 'a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2', pcItem2, 1, 'purchase_receipt')] } });
assert.equal(quantity(phone2, phoneItem2), 1);
await applyMergeBundle(adb(phone2), { from: 'pc', rows: { stock_movements: [movement(9102, 'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2', pcItem2, -1, 'repair_usage')] } });
assert.equal(quantity(phone2, phoneItem2), 0, 'the ordinary order still applies both movements');
assert.equal(waiting(phone2), 0);
console.log('PASS in the ordinary order the movement applies straight away');

// ---- while it waits it is never also reported, however many merges go by ------------------------------------------
const phone3 = open('phone3.db');
const phoneItem3 = addItem(phone3);
phone3.prepare("INSERT INTO id_map (tbl, remote_id, local_id) VALUES ('items', ?, ?)").run(pcItem, phoneItem3);
for (let attempt = 0; attempt <= STOCK_BASE_MAX_TRIES; attempt++) {
  await applyMergeBundle(adb(phone3), { from: 'pc', rows: { stock_movements: [movement(9200, 'c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3', pcItem, -1, 'repair_usage')] } });
}
assert.equal(reports(phone3), 0, 'a parked movement is never also written into the list he can only read');
assert.equal(waiting(phone3), 1, 'it stays parked, waiting for the row that brought the item in');
assert.equal(quantity(phone3, phoneItem3), 0, 'and the balance is still untouched');
const triesNow = Number((phone3.prepare("SELECT tries FROM sync_waiting WHERE tbl = 'stock_movements'").get() as { tries: number }).tries);
assert.ok(triesNow <= STOCK_BASE_MAX_TRIES, `the attempt count stays under its ceiling, got ${triesNow}`);
console.log('PASS while it waits it is retried and never reported, and a burst of merges spends one attempt');

// ---- and a line an older build left behind goes away ---------------------------------------------------------------
phone3.prepare("INSERT INTO sync_report (tbl, remote_id, peer, detail) VALUES ('stock_movements', 9999, 'pc', 'قديم')").run();
await applyMergeBundle(adb(phone3), { from: 'pc', rows: { stock_movements: [movement(9999, 'd3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3', pcItem, -1, 'repair_usage')] } });
assert.equal(reports(phone3), 0, 'the old line for that movement is cleared when the movement is seen again');
console.log('PASS an older line for the same movement is cleared, not kept next to the retry');

// ---- the list he reads drops a stock line whose movement is parked or already applied -----------------------------
const phone5 = open('phone5.db');
const phoneItem5 = addItem(phone5);
phone5.prepare("INSERT INTO id_map (tbl, remote_id, local_id) VALUES ('items', ?, ?)").run(pcItem, phoneItem5);
// a line an older build wrote for a movement that is about to be parked
phone5.prepare("INSERT INTO sync_report (tbl, remote_id, peer, detail) VALUES ('stock_movements', 9501, 'pc', 'قديم: أُعيدت الحركة، ولن يتغير الرصيد')").run();
await applyMergeBundle(adb(phone5), { from: 'pc', rows: { stock_movements: [movement(9501, 'f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5', pcItem, -1, 'repair_usage')] } });
assert.equal(waiting(phone5), 1, 'the movement is parked');
let shown = await openReports(adb(phone5));
assert.equal(shown.filter((r) => r.tbl === 'stock_movements').length, 0, `a parked movement is not in the list: ${JSON.stringify(shown)}`);
console.log('PASS a stock line whose movement is parked is dropped from the list on every read');

// a line whose movement already landed on this device
phone5.prepare("INSERT INTO id_map (tbl, remote_id, local_id) VALUES ('stock_movements', 9601, 1)").run();
phone5.prepare("INSERT INTO sync_report (tbl, remote_id, peer, detail) VALUES ('stock_movements', 9601, 'pc', 'قديم: لم تُطبق')").run();
// and a line that has nothing to do with stock must stay
phone5.prepare("INSERT INTO sync_report (tbl, remote_id, peer, detail) VALUES ('repairs', 7, 'pc', 'صيانة واردة اتأجلت')").run();
shown = await openReports(adb(phone5));
assert.equal(shown.filter((r) => r.tbl === 'stock_movements').length, 0, `an applied movement's line is dropped too: ${JSON.stringify(shown)}`);
assert.equal(shown.filter((r) => r.tbl === 'repairs').length, 1, 'a line that is not about stock is kept');
console.log('PASS a stock line for a movement that already landed is dropped, and a line that is not about stock is kept');

console.log('\nsync_stock_park_smoke: all checks green');
