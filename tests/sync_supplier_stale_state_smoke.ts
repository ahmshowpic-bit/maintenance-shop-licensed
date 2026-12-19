// Realistic stale-state reproduction of the 19 Dec live failure:
// phone 5,283 vs PC 4,503 while reconciling/connected, dead Google session.
// The PC carries stale remote-id aliases from an earlier journal generation
// (same numeric row ids, different row UIDs), presence pending is stale at 0,
// the listener claims live, and a reconcile is already marked in progress.
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { failureText } from '../backend/src/core/sync/failureText';
import { sessionActionNeeded, visibleSessionProblem } from '../backend/src/core/sync/sessionState';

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
});
check('starting PC totals are live 57,043 / 52,540', JSON.stringify(await totals(pc)) === JSON.stringify({ purchases: 5704300, paid: 5254000 }));

await phone.db.run(`INSERT INTO supplier_purchases (supplier_id,item_name,quantity,unit_cost,total_cost,paid_amount)
  VALUES (1,'فاتورة هاتف',1,178000,178000,0)`);
await phone.db.run("INSERT INTO supplier_payments (supplier_id,amount,paid_at) VALUES (1,100000,'2026-12-19T13:00:00.000Z')");
await phone.db.run(`INSERT INTO supplier_payment_allocations (payment_id,purchase_id,amount)
  SELECT p.id, pu.id, 100000 FROM supplier_payments p, supplier_purchases pu
  WHERE p.amount=100000 AND pu.total_cost=178000 ORDER BY p.id DESC, pu.id DESC LIMIT 1`);
const phoneRows = await phone.db.all<{ tbl: string; id: number }>(
  `SELECT 'supplier_purchases' AS tbl, id FROM supplier_purchases WHERE total_cost=178000
   UNION ALL SELECT 'supplier_payments', id FROM supplier_payments WHERE amount=100000
   UNION ALL SELECT 'supplier_payment_allocations', id FROM supplier_payment_allocations WHERE amount=100000`);
check('phone totals are live 58,823 / 53,540', JSON.stringify(await totals(phone)) === JSON.stringify({ purchases: 5882300, paid: 5354000 }));

// Stale aliases: an earlier journal used these same numeric ids for the old
// PC rows. The arriving rows have different UIDs and must land as new rows.
for (const r of phoneRows) {
  await pc.db.run('INSERT OR REPLACE INTO sync_alias (tbl, remote_id, local_id) VALUES (?, ?, 1)', r.tbl, r.id);
}
// Stale presence + reconcile already in flight + fresh REST drain stamp.
await pc.db.run(`INSERT INTO settings (key,value) VALUES ('sync_peer_pending','0')
  ON CONFLICT(key) DO UPDATE SET value='0'`);
await pc.db.run(`INSERT INTO settings (key,value) VALUES ('sync_last_rest_drain_at',?)
  ON CONFLICT(key) DO UPDATE SET value=excluded.value`, String(Date.now()));
await pc.db.run("UPDATE sync_bootstrap SET detail='owing-reconcile' WHERE id=1").catch(() => undefined);

const published = await firestoreExchange(phone.db, phone.ctx);
check('phone publishes despite reconcile state', published.sent >= 3 && published.failed.length === 0, JSON.stringify(published));

const received = await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });
check('PC reads trapped supplier change', received.read >= 3, `read=${received.read}`);
check('PC totals become phone totals exactly', JSON.stringify(await totals(pc)) === JSON.stringify({ purchases: 5882300, paid: 5354000 }), JSON.stringify(await totals(pc)));
check('supplier due becomes 5,283 EGP', (await totals(pc)).purchases - (await totals(pc)).paid === 528300);

await firestoreExchange(phone.db, phone.ctx);
const pending = await count(phone.db, 'SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL');
check('phone queue acked only after PC landed rows', pending === 0, `pending=${pending}`);

const again = await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });
check('second PC exchange does not duplicate', JSON.stringify(await totals(pc)) === JSON.stringify({ purchases: 5882300, paid: 5354000 }) && again.received === 0);
check('exactly one new purchase/payment/allocation on PC',
  await count(pc.db, 'SELECT COUNT(*) AS n FROM supplier_purchases WHERE total_cost=178000') === 1
  && await count(pc.db, 'SELECT COUNT(*) AS n FROM supplier_payments WHERE amount=100000') === 1
  && await count(pc.db, 'SELECT COUNT(*) AS n FROM supplier_payment_allocations WHERE amount=100000') === 1);

// A Firestore rules denial is not proof the Google grant expired.
const denied = failureText(new Error('403 PERMISSION_DENIED: Missing or insufficient permissions.'));
check('rules denial is not labelled expired Google session', !denied.includes('انتهت جلسة حساب Google'), denied);
const shot = { signedIn: false, bootstrapState: 'bootstrapping', peerOnline: true, reconciling: true, grantLinked: true, needsReauth: true };
check('linked + reconciling + phone connected needs no re-link', sessionActionNeeded(shot) === false);
check('expired-Google warning absent in that state', visibleSessionProblem({ message: 'انتهت جلسة حساب Google. أعد ربط الحساب من بطاقة المزامنة.' }, shot) === null);

await fake.close();
done();
