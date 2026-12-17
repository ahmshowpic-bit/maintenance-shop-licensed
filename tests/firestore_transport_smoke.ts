// Run: npx tsx tests/firestore_transport_smoke.ts — protocol 2 exchange end to end on the rules-enforcing fake.
// Claim + pairing + bootstrap first (the phone is read-only until verified), then both directions, a delivery
// with its money, a same-field edit settled by acceptance order, offline-then-online, and replay safety.
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openConflicts } from '../backend/src/core/sync/conflicts';
import { openReview } from '../backend/src/core/sync/merge';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387')");
await pc.db.run(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at)
                 VALUES (167,'DV-0167',167,1,'X626B','بطارية',75000,75000,'in_repair','2026-12-14T09:00:00.000Z')`);
await pairAndBootstrap(pc, phone);
check('bootstrap brought the customer and the repair to the phone',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs')) === 1
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'محمد مصطفى'")) === 1);

// phone -> computer, then computer -> phone
await phone.db.run("UPDATE repairs SET notes = 'من الموبايل' WHERE id = 1");
const sent = await firestoreExchange(phone.db, phone.ctx);
check('the verified phone publishes its changes', sent.sent >= 1, `sent=${sent.sent}`);
await firestoreExchange(pc.db, pc.ctx);
check('the computer takes the phone edit',
  (await pc.db.get<{ notes: string }>('SELECT notes FROM repairs WHERE id = 1'))?.notes === 'من الموبايل');
await pc.db.run("UPDATE repairs SET status = 'delivered' WHERE id = 1");
await pc.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 75000, '2026-12-16T20:00:00.000Z')");
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
const shape = await phone.db.get<{ status: string; pays: number; remaining: number }>(
  `SELECT status, (SELECT COUNT(*) FROM repair_payments WHERE repair_id = 1 AND deleted_at IS NULL) AS pays,
          (SELECT remaining FROM v_repair_financials WHERE repair_id = 1) AS remaining FROM repairs WHERE id = 1`);
check('the delivery and its money arrive once on the phone',
  shape?.status === 'delivered' && shape?.pays === 1 && shape?.remaining === 0, JSON.stringify(shape));

// same field from the same base: the phone publishes first, so its value wins on both; loser review-logged
await phone.db.run("UPDATE repairs SET notes = 'ملاحظة الموبايل' WHERE id = 1");
await pc.db.run("UPDATE repairs SET notes = 'ملاحظة الكومبيوتر' WHERE id = 1");
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
const notes = async (db: typeof pc.db) => (await db.get<{ notes: string }>('SELECT notes FROM repairs WHERE id = 1'))?.notes;
check('same-field: both converge on the first-accepted value, no question',
  (await notes(pc.db)) === 'ملاحظة الموبايل' && (await notes(phone.db)) === 'ملاحظة الموبايل'
  && (await openConflicts(pc.db)).length === 0 && (await openConflicts(phone.db)).length === 0,
  `pc=${await notes(pc.db)} phone=${await notes(phone.db)}`);
check('same-field: the losing value is in the review log',
  (await openReview(pc.db)).some((e) => e.column === 'notes' && e.lost === 'ملاحظة الكومبيوتر'));

// offline then online: a dead endpoint loses nothing, the journal stays pending
await phone.db.run("INSERT INTO customers (name, phone) VALUES ('سيد','01000000009'), ('جوزيف','01000000010'), ('محمود','01000000011')");
const dead = createFirestoreClient({ projectId: 'demo-shop', apiKey: 'unused', baseUrl: 'http://127.0.0.1:9' });
dead.setShopId(phone.client.shopId()); dead.useToken(phone.uid, phone.uid);
let failed = '';
try { await firestoreExchange(phone.db, { role: 'android', client: dead, deviceUid: phone.uid }); }
catch (e) { failed = String((e as Error).message).slice(0, 60); }
check('with no connection the exchange fails and nothing is lost',
  failed !== '' && (await count(phone.db, 'SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL')) >= 3,
  `${failed} pending=${await count(phone.db, 'SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL')}`);
const online = await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
check('back online, all three arrive', online.sent >= 3 && (await count(pc.db, 'SELECT COUNT(*) AS n FROM customers')) === 4,
  `sent=${online.sent} customers=${await count(pc.db, 'SELECT COUNT(*) AS n FROM customers')}`);

// replay: rewind the cursor; applied-markers mean re-delivery applies nothing twice
await pc.db.run("UPDATE sync_cursor SET seq = 0 WHERE peer = 'android'");
await firestoreExchange(pc.db, pc.ctx);
check('re-reading the queue duplicates nothing',
  (await count(pc.db, 'SELECT COUNT(*) AS n FROM customers')) === 4
  && (await count(pc.db, 'SELECT COUNT(*) AS n FROM repair_payments')) === 1);

await fake.close();
done();
