// Defect 2 (Muse's review): the resend counter was never reset.
//
// `resendTrapped` counts its attempts per row (`sync_repair_tries:<tbl>:<row_id>`) and stops at three, so a row the other
// device genuinely refuses cannot become a publish loop. Nothing cleared that count when the row was acknowledged — so a
// row that used up its three attempts once carried the cap for ever, and the NEXT trapped change to the same row was never
// re-sent at all. That is the same silence the repair exists to end, one day later.
//
// This proof spends the three attempts, lets the peer acknowledge the row, and then traps a new change to the same row.
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { resendTrapped, TRAPPED_MAX_TRIES } from '../backend/src/core/sync/protocol';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO suppliers (name, phone) VALUES ('مورد تجريبي أ','0000000000')");
await pairAndBootstrap(pc, phone);

const traps = async (): Promise<void> => {
  await phone.db.run("UPDATE change_log SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 minutes') WHERE acked_at IS NULL AND superseded_at IS NULL");
};
const tries = async (): Promise<number> =>
  Number((await phone.db.get<{ value: string }>("SELECT value FROM settings WHERE key LIKE 'sync_repair_tries:%'"))?.value ?? 0) || 0;

// A change that is delivered and never confirmed, and the three attempts it is allowed.
await phone.db.run(`INSERT INTO supplier_purchases (supplier_id,item_name,quantity,unit_cost,total_cost,paid_amount)
  VALUES (1,'بند أول',1,5000,5000,0)`);
await firestoreExchange(phone.db, phone.ctx);
await traps();
let spent = 0;
for (let i = 0; i < TRAPPED_MAX_TRIES; i += 1) {
  await traps();
  spent += await resendTrapped(phone.db, Date.now() + i * 10 * 60_000);
}
check('the attempts are spent and then capped', spent === TRAPPED_MAX_TRIES && await tries() === TRAPPED_MAX_TRIES,
  `spent=${spent} tries=${await tries()}`);
await traps();
check('a capped row is not re-sent again', await resendTrapped(phone.db, Date.now() + 60 * 60_000) === 0);

// The peer takes the row: every entry for it is acknowledged.
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });
await firestoreExchange(phone.db, phone.ctx);
check('the row is acknowledged by the computer',
  await count(phone.db, "SELECT COUNT(*) AS n FROM change_log WHERE tbl='supplier_purchases' AND acked_at IS NULL AND superseded_at IS NULL") === 0);
check('an acknowledged row leaves no repair counter behind', await tries() === 0, `tries=${await tries()}`);

// A NEW trapped change to the SAME row must start its own count and be re-sent.
await phone.db.run("UPDATE supplier_purchases SET item_name = 'بند أول معدل' WHERE item_name = 'بند أول'");
await firestoreExchange(phone.db, phone.ctx);
await traps();
const resentAgain = await resendTrapped(phone.db);
check('a later trapped change to the same row is re-sent again', resentAgain === 1, `resent=${resentAgain}`);
check('and the new count is one, not four', await tries() === 1, `tries=${await tries()}`);

await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });
await firestoreExchange(phone.db, phone.ctx);
check('the change lands once on the computer',
  await count(pc.db, "SELECT COUNT(*) AS n FROM supplier_purchases WHERE item_name = 'بند أول معدل'") === 1
  && await count(pc.db, "SELECT COUNT(*) AS n FROM supplier_purchases WHERE total_cost = 5000") === 1);
check('and its counter is cleared again after the ack', await tries() === 0, `tries=${await tries()}`);

await fake.close();
done();
