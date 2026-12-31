// Run: npx tsx tests/sync_auto_reconcile_smoke.ts — «المصالحة التلقائية»: the device that holds the rows re-sends exactly
// the ones the peer lacks, with no session, no button and no user. Real encrypted DB for the local side, a fake Firestore.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import type { ADb } from '../backend/src/core/database/adb';
import type { FirestoreClient, FsDoc } from '../backend/src/core/sync/firestoreClient';
import {
  autoReconcile, clearThrottle, localDigests, publishDigest, RECONCILE_TABLES, PASS_ROW_BUDGET, ROW_MAX_TRIES, PASS_STATUS_KEY,
  PASS_INTERVAL_MS, PEER_DIGEST_FRESH_MS, PASS_BUCKET_BUDGET,
} from '../backend/src/core/sync/autoReconcile';
import { applyMergeBundle } from '../backend/src/core/sync/merge';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-'));
const open = (name: string) => {
  const app = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: app.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app.capabilities });
  return app.db;
};

/** The ADb interface the sync core uses, over better-sqlite3. */
const adb = (db: ReturnType<typeof open>): ADb => ({
  all: async (sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as never,
  get: async (sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as never,
  run: async (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args) as never,
  exec: async (sql: string) => { db.exec(sql); },
  pragma: async () => undefined,
} as unknown as ADb);

class FakeCloud {
  docs = new Map<string, FsDoc>();
  client(): FirestoreClient {
    const store = this;
    return {
      shopId: () => 'shop', setShopId: () => undefined, useToken: () => undefined, uid: () => 'uid', token: () => 't',
      publish: async () => ({ acceptedAt: '', alreadyExisted: false }), changes: async () => [], devices: async () => [],
      publishDevice: async () => undefined, deviceInfo: async () => null,
      getDoc: async (p: string) => store.docs.get(p) ?? null,
      patchDoc: async (p: string, fields: Record<string, string | number | boolean | null>) => {
        const doc: FsDoc = { id: p.split('/').pop() ?? '', fields: { ...(store.docs.get(p)?.fields ?? {}), ...fields }, createTime: '', updateTime: '' };
        store.docs.set(p, doc); return doc;
      },
      deleteDoc: async () => undefined, deleteDocs: async () => undefined, listDocs: async () => [], changeNames: async () => [],
    } as unknown as FirestoreClient;
  }
}

const put = (db: ReturnType<typeof open>, key: string, value: string) =>
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);

/** The peer is online and owes nothing: the pass is allowed to run. */
const peerOnline = (db: ReturnType<typeof open>) => {
  put(db, 'sync_presence_peer_at', new Date().toISOString());
  put(db, 'sync_peer_pending', '0');
};

const insertCapital = (db: ReturnType<typeof open>, amount: number, kind: string, uid: string) => {
  const id = Number(db.prepare('INSERT INTO capital_transactions (amount, kind) VALUES (?, ?)').run(amount, kind).lastInsertRowid);
  db.prepare("UPDATE sync_uid SET uid = ? WHERE tbl = 'capital_transactions' AND local_id = ?").run(uid, id);
  return id;
};
const insertProfit = (db: ReturnType<typeof open>, amount: number, kind: string, uid: string) => {
  const id = Number(db.prepare('INSERT INTO profit_transactions (amount, kind) VALUES (?, ?)').run(amount, kind).lastInsertRowid);
  db.prepare("UPDATE sync_uid SET uid = ? WHERE tbl = 'profit_transactions' AND local_id = ?").run(uid, id);
  return id;
};
/** A settled shop: nothing waiting to be sent. Seeding rows journals them, so the test acks them first. */
const drainQueue = (db: ReturnType<typeof open>) =>
  db.prepare("UPDATE change_log SET acked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE acked_at IS NULL").run();

const journalCount = (db: ReturnType<typeof open>) =>
  Number((db.prepare("SELECT COUNT(*) AS n FROM change_log WHERE actor = 'sync-compare'").get() as { n: number }).n);

const pc = open('pc.db');
const phone = open('phone.db');
const cloud = new FakeCloud();
const client = cloud.client();

// His case: the computer holds a transfer (capital +1,580 and −2,500, profit −1,580) that the phone never received.
const uidA = '4a2d8c102de90c014b00614c653d4ccb';
const uidB = '08f01adced7604b0a2db30a39bad70ff';
const uidC = 'aed97262e2bd77d916d4c886a58d5ad4';
insertCapital(pc, 158000, 'profit_transfer', uidA);
insertCapital(pc, -250000, 'supplier_payment', uidB);
// a profit balance exists on both sides, so the transfer out is allowed by the ledger guard
const sharedProfit = '22222222222222222222222222222222';
insertProfit(pc, 200000, 'repair_collection', sharedProfit);
insertProfit(phone, 200000, 'repair_collection', sharedProfit);
insertProfit(pc, -158000, 'transfer_to_capital', uidC);
// the phone agrees on everything else: one shared row both sides already have
const shared = '11111111111111111111111111111111';
insertCapital(pc, 500000, 'deposit', shared);
insertCapital(phone, 500000, 'deposit', shared);

peerOnline(pc);
peerOnline(phone);
drainQueue(pc); drainQueue(phone);
const generation = 1;   // one paired shop; the digest is generation-scoped so a re-link invalidates it

// the phone publishes its digest first (it has only the shared row)
await publishDigest(adb(phone), client, 'android', generation);
const phoneDigestBefore = cloud.docs.get('ledgerDigest/android');
assert.ok(phoneDigestBefore);

// ---- one pass on the computer: it re-sends exactly the three rows it holds and the phone lacks --------------------
const first = await autoReconcile(adb(pc), client, 'pc', generation, Date.now());
assert.equal(first.skipped, undefined, `the pass ran: ${JSON.stringify(first)}`);
assert.equal(first.repaired, 3, `exactly three rows re-sent, got ${first.repaired}`);
assert.equal(journalCount(pc), 3);
const journal = pc.prepare("SELECT tbl FROM change_log WHERE actor = 'sync-compare' ORDER BY rowid").all() as Array<{ tbl: string }>;
assert.deepEqual(journal.map((j) => j.tbl).sort(), ['capital_transactions', 'capital_transactions', 'profit_transactions']);
console.log('PASS the computer re-sends exactly the three rows the phone lacks, with no session and no button');

// the shared row both already have was never re-sent
const resent = pc.prepare("SELECT row_id FROM change_log WHERE actor = 'sync-compare'").all() as Array<{ row_id: number }>;
const sharedId = Number((pc.prepare("SELECT local_id AS id FROM sync_uid WHERE uid = ?").get(shared) as { id: number }).id);
assert.ok(!resent.some((r) => Number(r.row_id) === sharedId), 'a row both devices hold is never re-sent');
console.log('PASS a row both devices already hold is left alone');

// ---- a second pass inside the interval does nothing ---------------------------------------------------------------
const second = await autoReconcile(adb(pc), client, 'pc', generation, Date.now() + 1_000);
assert.equal(second.skipped, 'throttled');
assert.equal(journalCount(pc), 3);
console.log('PASS the pass interval stops a second pass a second later');

// ---- a peer that stopped publishing its digest is a closed device, whatever its presence setting says -------------
// Presence is written by the peer's own exchange tick, and an idle device never runs one — so the pass must judge the
// digest, not the setting. Here the setting says «online» while the digest is ten minutes old.
// The pass interval is fifteen minutes now, so the next pass has to be asked for past it, and the digest has to be
// older than the freshness bound (the interval plus five minutes) for this to mean «the phone is closed».
const closedAt = Date.now() + PASS_INTERVAL_MS + 60_000;
put(pc, 'sync_presence_peer_at', new Date(closedAt).toISOString());
clearThrottle(adb(pc)); drainQueue(pc);
const closedDoc = cloud.docs.get('ledgerDigest/android')!;
cloud.docs.set('ledgerDigest/android', { ...closedDoc, fields: { ...closedDoc.fields, at: new Date(closedAt - (PEER_DIGEST_FRESH_MS + 5 * 60_000)).toISOString() } });
const offline = await autoReconcile(adb(pc), client, 'pc', generation, closedAt);
assert.equal(offline.skipped, 'peer-digest-stale', `a stale digest means a closed device: ${JSON.stringify(offline)}`);
assert.equal(journalCount(pc), 3, 'nothing was re-sent while the phone was closed');
console.log('PASS a peer whose digest went stale is treated as closed, even with a fresh presence setting');

// ---- a stale peer digest is refused the same way -----------------------------------------------------------------
const staleAt = Date.now() + 2 * PASS_INTERVAL_MS + 60_000;
put(pc, 'sync_presence_peer_at', new Date(staleAt).toISOString());   // the peer is online AT the pass time
put(pc, 'sync_peer_pending', '0');
const staleDoc = cloud.docs.get('ledgerDigest/android')!;
cloud.docs.set('ledgerDigest/android', { ...staleDoc, fields: { ...staleDoc.fields, at: new Date(staleAt - 60 * 60_000).toISOString() } });
drainQueue(pc);
const stale = await autoReconcile(adb(pc), client, 'pc', generation, staleAt);
assert.equal(stale.skipped, 'peer-digest-stale');
console.log('PASS an hour-old digest is treated as a closed device');

// ---- the budget and the attempt ceiling bound the work ------------------------------------------------------------
peerOnline(pc);
await publishDigest(adb(phone), client, 'android', generation);
clearThrottle(adb(pc));
const many = open('many.db');
peerOnline(many);
for (let i = 0; i < PASS_ROW_BUDGET + 50; i++) {
  const uid = `${(i + 16).toString(16).padStart(2, '0')}${String(i).padStart(30, '0')}`;
  insertCapital(many, 1000 + i, 'adjustment', uid);
}
// the phone is online with a fresh digest (its content did not change, so its timestamp is refreshed directly)
const freshDoc = cloud.docs.get('ledgerDigest/android')!;
cloud.docs.set('ledgerDigest/android', { ...freshDoc, fields: { ...freshDoc.fields, at: new Date().toISOString() } });
drainQueue(many);
const bounded = await autoReconcile(adb(many), client, 'pc', generation, Date.now());
// two budgets apply: at most 64 buckets opened and at most 200 rows re-sent. With these uids the bucket budget binds first.
assert.ok(bounded.repaired > 0 && bounded.repaired <= PASS_ROW_BUDGET, `a pass is bounded, got ${bounded.repaired}`);
// One row per opened bucket is the floor. It used to be written as a literal 64, from when the bucket budget was 64;
// the budget is 16 now, so the number has to come from the constant or the test measures an old build.
assert.ok(bounded.repaired >= PASS_BUCKET_BUDGET, `every opened bucket contributed at least one row, got ${bounded.repaired}`);
console.log(`PASS a pass is bounded: ${bounded.repaired} rows in one pass, never above ${PASS_ROW_BUDGET}`);

// the same rows are not attempted again inside the throttle window, and stop after ROW_MAX_TRIES
clearThrottle(adb(many)); drainQueue(many);
for (let pass = 0; pass < ROW_MAX_TRIES + 1; pass++) {
  // one attempt every 16 minutes: past the 15-minute per-row throttle, and the peer is fresh at each attempt
  const at = Date.now() + (pass + 1) * 16 * 60_000;
  put(many, 'sync_presence_peer_at', new Date(at).toISOString());
  put(many, 'sync_peer_pending', '0');
  const doc = cloud.docs.get('ledgerDigest/android')!;
  cloud.docs.set('ledgerDigest/android', { ...doc, fields: { ...doc.fields, at: new Date(at).toISOString() } });
  drainQueue(many);
  await autoReconcile(adb(many), client, 'pc', generation, at);
}
const throttle = JSON.parse(String((many.prepare("SELECT value FROM settings WHERE key = 'sync_auto_reconcile_rows'").get() as { value: string }).value)) as Record<string, { tries: number }>;
assert.ok(Object.values(throttle).every((r) => r.tries <= ROW_MAX_TRIES), 'no row is attempted more than the ceiling');
const status = JSON.parse(String((many.prepare("SELECT value FROM settings WHERE key = 'sync_auto_reconcile_status'").get() as { value: string }).value)) as { unresolved: Array<{ tbl: string; count: number }> };
assert.ok(status.unresolved.some((u) => u.tbl === 'capital_transactions' && u.count > 0), 'what could not be resolved is counted for the card');
console.log('PASS a row is attempted at most three times, and what is left is counted for the card');

// ---- a value that disagrees, not a missing row: the item's own row is re-sent ---------------------------------------
const priced = open('priced.db');
peerOnline(priced);
const itemUid = 'd4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4';
const itemId = Number(priced.prepare("INSERT INTO items (name, name_norm, category_id, purchase_price) VALUES ('C100','c100',1,500000)").run().lastInsertRowid);
priced.prepare("UPDATE sync_uid SET uid = ? WHERE tbl = 'items' AND local_id = ?").run(itemUid, itemId);
const pricedPhone = open('priced-phone.db');
pricedPhone.prepare("INSERT INTO items (name, name_norm, category_id, purchase_price) VALUES ('C100','c100',1,400000)").run();
pricedPhone.prepare("UPDATE sync_uid SET uid = ? WHERE tbl = 'items' AND local_id = 1").run(itemUid);
peerOnline(pricedPhone);
await publishDigest(adb(pricedPhone), client, 'android', generation);
const pricedDoc = cloud.docs.get('ledgerDigest/android')!;
cloud.docs.set('ledgerDigest/android', { ...pricedDoc, fields: { ...pricedDoc.fields, at: new Date().toISOString() } });
drainQueue(priced);
const valuePass = await autoReconcile(adb(priced), client, 'pc', generation, Date.now());
assert.ok(valuePass.repaired >= 1, `a disagreeing value is repaired: ${JSON.stringify(valuePass)}`);
const valueRows = priced.prepare("SELECT tbl FROM change_log WHERE actor = 'sync-compare'").all() as Array<{ tbl: string }>;
assert.ok(valueRows.some((r) => r.tbl === 'items'), `the item row is re-sent for its price: ${JSON.stringify(valueRows)}`);
console.log('PASS a value that disagrees (the purchase price) is repaired by re-sending the row, not by waiting for a missing row');

// ---- the digest is per table and only the changed buckets are opened ---------------------------------------------
const digests = await localDigests(adb(pc));
for (const tbl of RECONCILE_TABLES) assert.equal(digests[tbl].buckets.length, 256);
console.log('PASS every covered table publishes 256 buckets');

// ---- a pass a gate stops still leaves this device findable, and says which gate it was -----------------------------
const gated = open('gated.db');
peerOnline(gated);
drainQueue(gated);
put(gated, 'sync_auto_reconcile_status_at', String(Date.now()));      // inside the five-minute interval
const gatedClient = cloud.client();
const throttledPass = await autoReconcile(adb(gated), gatedClient, 'pc', generation, Date.now());
assert.equal(throttledPass.skipped, 'throttled');
assert.ok(cloud.docs.get('ledgerDigest/pc'), 'a throttled pass still publishes the digest, so the peer can find this device');
const record = JSON.parse(String((gated.prepare('SELECT value FROM settings WHERE key = ?').get(PASS_STATUS_KEY) as { value: string }).value));
assert.equal(record.gate, 'throttled', `the record names the gate: ${JSON.stringify(record)}`);
console.log('PASS a pass a gate stops still publishes the digest and records the gate');

const gated2 = open('gated2.db');
peerOnline(gated2);
drainQueue(gated2);
put(gated2, 'sync_peer_pending', '2');
const busy = await autoReconcile(adb(gated2), cloud.client(), 'pc', generation, Date.now());
assert.equal(busy.skipped, 'queue-busy');
const busyRecord = JSON.parse(String((gated2.prepare('SELECT value FROM settings WHERE key = ?').get(PASS_STATUS_KEY) as { value: string }).value));
assert.equal(busyRecord.gate, 'queue-busy');
assert.equal(busyRecord.peerPending, 2);
console.log('PASS a busy queue is recorded with its counts, not swallowed');

// ---- his real case end to end: the three rows move, and both devices end on the same numbers ----------------------
const resentRows = pc.prepare("SELECT row_id, tbl FROM change_log WHERE actor = 'sync-compare'").all() as Array<{ row_id: number; tbl: string }>;
const bundleRows: Record<string, Array<Record<string, unknown>>> = {};
for (const { row_id, tbl } of resentRows) {
  const row = pc.prepare(`SELECT * FROM ${tbl} WHERE id = ?`).get(row_id) as Record<string, unknown>;
  const uid = (pc.prepare('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?').get(tbl, row_id) as { uid: string }).uid;
  (bundleRows[tbl] ??= []).push({ ...row, __uid: uid, __author: 'pc', __seq: Number(row_id) });
}
await applyMergeBundle(adb(phone), { from: 'pc', rows: bundleRows as never });
const sumOf = (db: ReturnType<typeof open>, tbl: string) =>
  Number((db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM ${tbl}`).get() as { s: number }).s);
for (const tbl of ['capital_transactions', 'profit_transactions']) {
  assert.equal(sumOf(phone, tbl), sumOf(pc, tbl), `${tbl} agrees on both devices: phone ${sumOf(phone, tbl)} vs computer ${sumOf(pc, tbl)}`);
}
console.log('PASS after one pass while both devices are open and idle, the three rows land and both ledgers read the same');

console.log('\nsync_auto_reconcile_smoke: all checks green');
