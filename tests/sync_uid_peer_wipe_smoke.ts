// Defect 1 (Muse's review): the peer's uid for a row survived a wipe.
//
// `wipeSyncedTables` empties every merged table and clears `sync_uid`, `id_map`, `sync_alias` and the baselines — but it
// left `sync_uid_peer` behind. That table is a translation of the data that was just deleted: it says "the other device
// calls row 7 of suppliers «X»". The snapshot then refills the same row numbers with different records, so the surviving
// translation pointed at whichever record inherited the number, and a money row that named the old supplier by uid was
// attached to the new one instead of being parked.
//
// This proof plants exactly that: a mapping for a supplier that is about to disappear, a wipe, a different supplier
// taking the same row id, and an incoming purchase that names the gone supplier. It must be parked (no reference), never
// attached to the stranger.
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol_harness';
import { wipeSyncedTables } from '../backend/src/core/sync/protocol';
import { applyMergeBundle } from '../backend/src/core/sync/merge';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO suppliers (name, phone) VALUES ('مورد تجريبي أ','0000000000')");
await pairAndBootstrap(pc, phone);

// The phone learned a second name for supplier row 1 (the other device created the same record), then the owner
// replaces the phone's data from the computer.
await phone.db.run("INSERT INTO sync_uid_peer (tbl, uid, local_id) VALUES ('suppliers','gone-supplier-uid',1)");
check('the phone holds the peer name before the wipe',
  await count(phone.db, "SELECT COUNT(*) AS n FROM sync_uid_peer WHERE uid = 'gone-supplier-uid'") === 1);

await wipeSyncedTables(phone.db);
check('a wipe clears the peer names it can no longer translate',
  await count(phone.db, 'SELECT COUNT(*) AS n FROM sync_uid_peer') === 0);

// The snapshot refills row 1 with a DIFFERENT supplier.
await phone.db.run("INSERT INTO suppliers (id, name, phone) VALUES (1,'مورد تجريبي ب','1111111111')");
const before = await count(phone.db, 'SELECT COUNT(*) AS n FROM supplier_purchases');
const out = await applyMergeBundle(phone.db, {
  from: 'pc',
  rows: {
    supplier_purchases: [{
      id: 9, supplier_id: 1, item_name: 'بند باسم مورد قديم', quantity: 1, unit_cost: 5000, total_cost: 5000,
      paid_amount: 0, purchased_at: '2026-12-19T10:00:00.000Z',
      __uid: 'purchase-naming-a-gone-supplier', __author: 'pc', __seq: 3,
      __refs: { supplier_id: 'gone-supplier-uid' },
    }],
  },
} as never);
check('a reference to a row from before the wipe is parked, not attached to the row that reused its id',
  (out.waiting?.length ?? 0) === 1
  && await count(phone.db, 'SELECT COUNT(*) AS n FROM supplier_purchases') === before,
  JSON.stringify({ waiting: out.waiting, inserted: out.inserted }));
check('nothing was filed against the stranger that took the id',
  await count(phone.db, "SELECT COUNT(*) AS n FROM supplier_purchases WHERE item_name = 'بند باسم مورد قديم'") === 0);

// A live reference (one this device can still translate) keeps working: the fix must not park everything.
await phone.db.run("UPDATE sync_uid SET uid = 'live-supplier-uid' WHERE tbl = 'suppliers' AND local_id = 1");
const ok = await applyMergeBundle(phone.db, {
  from: 'pc',
  rows: {
    supplier_purchases: [{
      id: 10, supplier_id: 1, item_name: 'بند باسم مورد حالي', quantity: 1, unit_cost: 7000, total_cost: 7000,
      paid_amount: 0, purchased_at: '2026-12-19T11:00:00.000Z',
      __uid: 'purchase-naming-a-live-supplier', __author: 'pc', __seq: 4,
      __refs: { supplier_id: 'live-supplier-uid' },
    }],
  },
} as never);
check('a reference this device can still translate lands normally',
  (ok.inserted.supplier_purchases ?? 0) >= 1 && (ok.waiting?.length ?? 0) === 0,
  JSON.stringify({ inserted: ok.inserted, waiting: ok.waiting }));

await fake.close();
done();
