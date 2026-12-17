// Run: npx tsx tests/queue_seed_smoke.ts (from the repo root)
//
// The case he hit: the computer holds the shop's data, the phone was reinstalled and is empty, and nothing ever
// arrived. The old answer was a one-time queue seed; protocol 2 replaces it with the bootstrap snapshot
// (manifest + record-by-record verification), and seedQueueOnce is a deliberate no-op. Proven here: rows the
// computer already held — journal long marked sent — reach the empty phone through pairing/bootstrap, a second
// exchange queues nothing again, the seed queues nothing ever, and the other direction still works afterwards.
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol_harness';
import { firestoreExchange, seedQueueOnce } from '../backend/src/core/sync/firestore';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387'), ('سيد عبد الله','01000998877'), ('هالة فؤاد','01234567890')");
await pc.db.run(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at)
                 VALUES (167,'DV-0167',167,1,'X626B','بطارية',75000,75000,'in_repair','2026-12-14T09:00:00.000Z'),
                        (168,'DV-0168',168,2,'A03','شاشة',90000,90000,'ready','2026-12-15T09:00:00.000Z')`);
await pc.db.run("UPDATE change_log SET sent_at = '2026-12-01T00:00:00.000Z' WHERE sent_at IS NULL");
check('the computer has nothing pending before pairing', (await count(pc.db, 'SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL')) === 0);
check('and the phone has nothing at all', (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 0);
check('the old seed is a no-op', (await seedQueueOnce(pc.db, 'pc')) === 0 && (await seedQueueOnce(phone.db, 'android')) === 0);

await pairAndBootstrap(pc, phone);
check('the empty phone now has the customers', (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 3);
check('and their devices, with the right customer', (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs')) === 2
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM repairs r JOIN customers c ON c.id = r.customer_id WHERE c.name = 'سيد عبد الله'")) === 1);
check('the phone kept its own journal quiet', (await count(phone.db, 'SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL')) === 0);

const again = await firestoreExchange(pc.db, pc.ctx);
check('a second exchange queues nothing again', again.sent === 0, `sent=${again.sent}`);
await firestoreExchange(phone.db, phone.ctx);
check('and the phone still holds one copy of each row',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 3 && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs')) === 2);

await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل جديد','01000000000')");
check('seeding still does nothing, even with a new row present', (await seedQueueOnce(pc.db, 'pc')) === 0);
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
check('the new row travels as an ordinary post-bootstrap change',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل جديد'")) === 1);

await phone.db.run("UPDATE customers SET phone = '01111245388' WHERE name = 'محمد مصطفى'");
const back = await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
check('a change made on the phone still travels back to the computer',
  back.sent >= 1 && (await pc.db.get<{ phone: string }>("SELECT phone FROM customers WHERE name = 'محمد مصطفى'"))?.phone === '01111245388');

await fake.close();
done();
