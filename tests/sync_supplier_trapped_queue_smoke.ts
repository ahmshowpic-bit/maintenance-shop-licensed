// The 19 Dec live failure, rebuilt from the state his two devices are actually in:
//
//  - the phone holds the supplier invoice, its payment and its allocation (5,283 EGP due), the computer does not (4,503);
//  - the same supplier record exists on both devices under two different uids (each device created it; the merge keeps
//    the local uid when it recognises a row, and it used to forget the uid the other device calls it by);
//  - the phone's journal entry for that supplier was already acknowledged, so the packet that carries the invoice omits
//    the parent row and names the supplier only by uid;
//  - a reconcile/wait state and a queue that never returns to zero sit on top of that.
//
// Before the fix the three rows are parked as «مفيش مرجع» on the computer (the numeric translation that IS on file is
// never consulted when a uid is present), the cursor moves past them, nothing acknowledges them, nothing re-sends them,
// and every repair path waits for an empty queue. The number can then never move again, on either device, for ever.
//
// After the fix the reference resolves, the three rows land once, the queue settles, and a re-delivery changes nothing.
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { readControl, writeControl, resendTrapped, TRAPPED_MAX_TRIES } from '../backend/src/core/sync/protocol';
import { syncDigest } from '../backend/src/core/sync/compare';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO suppliers (name, phone) VALUES ('مورد تجريبي أ','0000000000')");
await pc.db.run(`INSERT INTO supplier_purchases (supplier_id,item_name,quantity,unit_cost,total_cost,paid_amount)
  VALUES (1,'رصيد سابق',1,5704300,5704300,0)`);
await pc.db.run("INSERT INTO supplier_payments (supplier_id,amount,paid_at) VALUES (1,5254000,'2026-12-18T10:00:00.000Z')");
await pc.db.run('INSERT INTO supplier_payment_allocations (payment_id,purchase_id,amount) VALUES (1,1,5254000)');
await pairAndBootstrap(pc, phone);

const totals = async (d: typeof pc) => ({
  purchases: await count(d.db, 'SELECT COALESCE(SUM(total_cost),0) AS n FROM supplier_purchases'),
  paid: await count(d.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM supplier_payments'),
  due: (await count(d.db, 'SELECT COALESCE(SUM(total_cost),0) AS n FROM supplier_purchases'))
     - (await count(d.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM supplier_payments')),
});
const pending = async (d: typeof pc) =>
  count(d.db, 'SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL');

check('live starting numbers: computer 57,043 / 52,540 / 4,503',
  JSON.stringify(await totals(pc)) === JSON.stringify({ purchases: 5704300, paid: 5254000, due: 450300 }));

// The phone touches the supplier (he corrected its number on the phone). Its journal entry for that row travels and is
// acknowledged — which is exactly why later packets leave the supplier row out and name it only by uid.
await phone.db.run("UPDATE suppliers SET phone = '0000000000' WHERE id = 1");
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });
await firestoreExchange(phone.db, phone.ctx);
check('phone supplier entry is acknowledged by the computer',
  await count(phone.db, "SELECT COUNT(*) AS n FROM change_log WHERE tbl='suppliers' AND acked_at IS NOT NULL") >= 1);

// The same record, two uids: each device created this supplier, so the computer holds it under its own uid and the
// phone under its own. This is the state the merge leaves behind — the row is never rewritten, its local uid is kept,
// and the peer's uid used to be forgotten.
await phone.db.run("UPDATE sync_uid SET uid = 'phone-own-supplier-uid' WHERE tbl = 'suppliers' AND local_id = 1");

// He books the supplier invoice on the phone: the invoice, the payment and the allocation.
await phone.db.run(`INSERT INTO supplier_purchases (supplier_id,item_name,quantity,unit_cost,total_cost,paid_amount)
  VALUES (1,'فاتورة هاتف',1,178000,178000,0)`);
await phone.db.run("INSERT INTO supplier_payments (supplier_id,amount,paid_at) VALUES (1,100000,'2026-12-19T13:00:00.000Z')");
await phone.db.run(`INSERT INTO supplier_payment_allocations (payment_id,purchase_id,amount)
  SELECT p.id, pu.id, 100000 FROM supplier_payments p, supplier_purchases pu
  WHERE p.amount=100000 AND pu.total_cost=178000 ORDER BY p.id DESC, pu.id DESC LIMIT 1`);
check('phone numbers are live 58,823 / 53,540 / 5,283',
  JSON.stringify(await totals(phone)) === JSON.stringify({ purchases: 5882300, paid: 5354000, due: 528300 }));

const published = await firestoreExchange(phone.db, phone.ctx);
check('phone publishes the invoice, payment and allocation', published.sent >= 3 && published.failed.length === 0,
  JSON.stringify({ sent: published.sent, failed: published.failed }));

const received = await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });
check('computer reads the trapped supplier change', received.read >= 3, `read=${received.read}`);
check('no row is left parked on the computer',
  await count(pc.db, 'SELECT (SELECT COUNT(*) FROM sync_waiting) + (SELECT COUNT(*) FROM sync_deferred) AS n') === 0,
  JSON.stringify(await pc.db.all('SELECT tbl, remote_id, column_name FROM sync_waiting')));
check('computer totals become the phone totals exactly',
  JSON.stringify(await totals(pc)) === JSON.stringify({ purchases: 5882300, paid: 5354000, due: 528300 }),
  JSON.stringify(await totals(pc)));
check('supplier due is 5,283 EGP on the computer', (await totals(pc)).due === 528300);
check('the money landed exactly once',
  await count(pc.db, 'SELECT COUNT(*) AS n FROM supplier_purchases WHERE total_cost=178000') === 1
  && await count(pc.db, 'SELECT COUNT(*) AS n FROM supplier_payments WHERE amount=100000') === 1
  && await count(pc.db, 'SELECT COUNT(*) AS n FROM supplier_payment_allocations WHERE amount=100000') === 1);
check('the supplier is not duplicated by the second uid',
  await count(pc.db, 'SELECT COUNT(*) AS n FROM suppliers') === 1);
check('the phone keeps its own data', JSON.stringify(await totals(phone)) === JSON.stringify({ purchases: 5882300, paid: 5354000, due: 528300 }));

await firestoreExchange(phone.db, phone.ctx);
check('the phone queue settles: nothing delivered and left unconfirmed', await pending(phone) === 0, `pending=${await pending(phone)}`);

// A second delivery of the same three rows must change nothing (uid identity + the allocation's own unique key).
await phone.db.run("INSERT INTO change_log (tbl,row_id,op,actor) VALUES ('supplier_purchases',2,'update','proof')");
await phone.db.run("INSERT INTO change_log (tbl,row_id,op,actor) VALUES ('supplier_payments',2,'update','proof')");
await phone.db.run("INSERT INTO change_log (tbl,row_id,op,actor) VALUES ('supplier_payment_allocations',2,'update','proof')");
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });
check('re-delivery does not duplicate the movement',
  JSON.stringify(await totals(pc)) === JSON.stringify({ purchases: 5882300, paid: 5354000, due: 528300 })
  && await count(pc.db, 'SELECT COUNT(*) AS n FROM supplier_payment_allocations') === 2);

// The reconcile/wait shape from the live devices: the computer opened a snapshot generation and is waiting for the
// phone; the phone holds work it is not allowed to publish. The repair must not lose the money or lock the phone out.
const control = await readControl(pc.client);
if (!control) throw new Error('no control');
await writeControl(pc.client, { ...control, phoneState: 'bootstrapping' });
await pc.db.run("UPDATE sync_bootstrap SET state='bootstrapping', detail='owing-reconcile' WHERE id=1");
const pair = `${await syncDigest(pc.db)}|${await syncDigest(phone.db)}`;
await pc.db.run(`INSERT INTO settings (key,value) VALUES ('sync_owing_reconcile_at',?),('sync_owing_reconcile_pair',?)
  ON CONFLICT(key) DO UPDATE SET value=excluded.value`, new Date().toISOString(), pair);
await pc.db.run(`INSERT INTO settings (key,value) VALUES ('sync_reconcile_state','waiting') ON CONFLICT(key) DO UPDATE SET value=excluded.value`);

for (let i = 0; i < 3; i += 1) {
  await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });
  await firestoreExchange(phone.db, phone.ctx);
}
check('a reconcile/wait state never locks the phone out or moves the number',
  JSON.stringify(await totals(pc)) === JSON.stringify({ purchases: 5882300, paid: 5354000, due: 528300 }),
  JSON.stringify(await totals(pc)));
check('the phone is publishing again after the reconcile state', await pending(phone) === 0, `pending=${await pending(phone)}`);

// The queue's one remaining dead end: an entry delivered and never confirmed. It must be re-journalled under a new
// sequence after the grace period, and only a bounded number of times.
await phone.db.run("INSERT INTO supplier_purchases (supplier_id,item_name,quantity,unit_cost,total_cost,paid_amount) VALUES (1,'بند مؤجل',1,5000,5000,0)");
await firestoreExchange(phone.db, phone.ctx);
await phone.db.run("UPDATE change_log SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 minutes') WHERE acked_at IS NULL AND superseded_at IS NULL");
const before = await pending(phone);
const resent = await resendTrapped(phone.db);
check('a delivered-never-confirmed entry is re-journalled once', before > 0 && resent === 1, `pending=${before} resent=${resent}`);
check('re-journalling settles the old entry instead of leaving two',
  await pending(phone) === before, `pending=${await pending(phone)}`);
const again = await resendTrapped(phone.db);
check('re-sending is bounded (no publish loop)', again === 0, `resent=${again}`);
const tries = await count(phone.db, "SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'sync_repair_tries:%'");
check('each re-send is counted against its row', tries === 1, `rows=${tries}`);
// The replacement travels and is trapped again: the next attempt waits for the spacing window.
await phone.db.run("UPDATE change_log SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 minutes') WHERE acked_at IS NULL AND superseded_at IS NULL");
const tooSoon = await resendTrapped(phone.db, Date.now() + 60_000);
check('a repeat attempt inside the spacing window is refused', tooSoon === 0, `resent=${tooSoon}`);
const second = await resendTrapped(phone.db, Date.now() + 6 * 60_000);
check('a second attempt is allowed after the spacing window', second === 1, `resent=${second}`);
await phone.db.run("UPDATE change_log SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 minutes') WHERE acked_at IS NULL AND superseded_at IS NULL");
const third = await resendTrapped(phone.db, Date.now() + 12 * 60_000);
const fourth = await resendTrapped(phone.db, Date.now() + 24 * 60 * 60_000);
check('attempts are capped per row', third === 1 && fourth === 0, `third=${third} fourth=${fourth}`);
check('the cap is a small fixed number', TRAPPED_MAX_TRIES === 3);

await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });
check('the re-sent row lands once on the computer',
  await count(pc.db, "SELECT COUNT(*) AS n FROM supplier_purchases WHERE item_name='بند مؤجل'") === 1,
  JSON.stringify(await totals(pc)));

await fake.close();
done();
