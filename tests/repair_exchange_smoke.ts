// Run: npx tsx tests/repair_exchange_smoke.ts — the pull, end to end on two real databases: the phone asks for a row it
// does not hold, the computer answers it, the phone applies it through the merge, and applying the same answer twice
// leaves the same state. Before the wiring these assertions fail at the first one: the phone simply never gets the row,
// which is the state his shop has been in since yesterday (a repair_items row waiting for a repair it has never had).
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
import { writeRepairRequests, parseAnswer, missingFromMine, repairInboxPath, repairAnswersPath } from '../backend/src/core/sync/repairTransfer';
import { answerInbox, applyAnswer } from '../backend/src/core/sync/repairExchange';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-exchange-'));
const open = (name: string) => {
  const app = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: app.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app.capabilities });
  return app.db;
};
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
      deleteDoc: async (p: string) => { store.docs.delete(p); return undefined; },
      deleteDocs: async () => undefined, listDocs: async () => [], changeNames: async () => [],
    } as unknown as FirestoreClient;
  }
}

const at = new Date().toISOString();
const pc = open('pc.db');
const phone = open('phone.db');
const cloud = new FakeCloud();
const client = cloud.client();

// The computer holds an item the phone has never seen.
const cat = Number(pc.prepare("INSERT INTO categories (name) VALUES ('قطع')").run().lastInsertRowid);
const itemId = Number(pc.prepare("INSERT INTO items (name, name_norm, category_id, quantity, min_quantity, purchase_price, sell_price) VALUES ('شاشة A15', 'شاشةa15', ?, 3, 1, 250000, 320000)").run(cat).lastInsertRowid);
const ITEM_UID = 'uid-item-a15';
// The row may already have a uid from the app's own trigger: this test owns the uid, so it sets it explicitly.
pc.prepare('INSERT INTO sync_uid (tbl, local_id, uid) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET uid = excluded.uid').run('items', itemId, ITEM_UID);

// The phone asks for it — the same request the pass writes when it counts `incoming`.
const asked = await writeRepairRequests(client, 'android', [{ tbl: 'items', bucket: 0, uids: [ITEM_UID] }], 7, at);
assert.equal(asked.requested, 1, 'the phone asked for one row');
assert.ok(cloud.docs.has(repairInboxPath('pc')), 'the ask landed in the computer\'s inbox');

// The computer answers, through the same code the pass calls.
const answered = await answerInbox(adb(pc), client, 'pc', at);
assert.equal(answered.answered, 1, 'the computer answered with the one row it holds');
const answerDoc = cloud.docs.get(repairAnswersPath('android'));
assert.ok(answerDoc, 'the answer landed in the phone\'s inbox');
const parsed = parseAnswer(answerDoc!.fields as never, (j) => crypto.createHash('sha256').update(j).digest('hex'));
assert.ok(parsed && parsed.count === 1, 'the answer is whole and carries its digest');
assert.ok(!cloud.docs.has(repairInboxPath('pc')), 'the request is cleared once it is answered');

// The phone applies it through the merge.
const applied = await applyAnswer(adb(phone), client, 'android', at);
assert.equal(applied.applied, 1, 'the phone applied one row');
const landed = phone.prepare("SELECT i.name, i.sell_price FROM items i JOIN sync_uid s ON s.local_id = i.id AND s.tbl = 'items' WHERE s.uid = ?").get(ITEM_UID) as { name: string; sell_price: number } | undefined;
assert.ok(landed, 'the row is on the phone now — this is the assertion that fails before the wiring');
assert.equal(landed!.name, 'شاشة A15', 'with the values the computer held');
assert.equal(landed!.sell_price, 320000, 'including the price');
console.log('PASS a row that existed only on the computer arrived on the phone through the request and the answer');

// Applying the same answer twice leaves the same state.
cloud.docs.set(repairAnswersPath('android'), answerDoc!);
const countBefore = (phone.prepare("SELECT COUNT(*) AS n FROM items").get() as { n: number }).n;
await applyAnswer(adb(phone), client, 'android', at);
const countAfter = (phone.prepare("SELECT COUNT(*) AS n FROM items").get() as { n: number }).n;
assert.equal(countAfter, countBefore, 'the same answer applied twice did not duplicate the row');
const rowAfter = phone.prepare("SELECT sell_price FROM items WHERE id = (SELECT local_id FROM sync_uid WHERE tbl = 'items' AND uid = ?)").get(ITEM_UID) as { sell_price: number };
assert.equal(rowAfter.sell_price, 320000, 'and the values are unchanged');
console.log('PASS the same answer applied twice leaves the same state');

// And the ask is now empty: what the pass counted as `incoming` has arrived.
const mine = (phone.prepare("SELECT uid FROM sync_uid WHERE tbl = 'items'").all() as Array<{ uid: string }>).map((r) => r.uid);
assert.deepEqual(missingFromMine([ITEM_UID], mine), [], 'incoming for this row is now zero');
console.log('PASS incoming reaches zero for the row that arrived');

console.log('\nrepair_exchange_smoke: all checks green');
