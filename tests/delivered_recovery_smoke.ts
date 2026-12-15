// Run: npx tsx tests/delivered_recovery_smoke.ts — putting a delivered-then-reverted repair right, without losing the money.
// DV-0167 was delivered, then showed back under الصيانة with no المتبقي line: the payment is on the repair, the status is
// not. This proves what pressing «تسليم» again does to the books — nothing may be counted twice.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildContainer } from '../backend/src/container';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'delivered-recovery-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const o = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir, capabilities: caps });
const db = o.db;
const c = buildContainer({ db, capabilities: caps });
const devices = c.services.devices;

db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387')").run();
db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (167,'DV-0167',167,1,'X626B','بطارية',75000,75000,'in_repair','2026-12-14T09:00:00.000Z')").run();
// the customer paid in full, then the repair was delivered
devices.addPayment(1, { amount: 75000, paidAt: '2026-12-15T20:00:00.000Z' });
devices.changeStatus(1, 'delivered', null);
const moneyBefore = c.services.treasury.postedForRepair(1);
const state = (): { status: string; remaining: number; deliveredAt: string | null } => {
  const row = db.prepare('SELECT status, delivered_at FROM repairs WHERE id = 1').get() as { status: string; delivered_at: string | null };
  const fin = db.prepare('SELECT total, paid FROM v_repair_financials WHERE id = 1').get() as { total: number; paid: number };
  return { status: row.status, remaining: fin.total - fin.paid, deliveredAt: row.delivered_at };
};
check('delivered and paid in full', state().status === 'delivered' && state().remaining === 0, JSON.stringify(state()));
check('the drawer and the profit have it once', moneyBefore.capital === 75000, JSON.stringify(moneyBefore));

// what the sync did to him: the status is back in the workshop, the payment and the delivered date are still there
db.prepare("UPDATE repairs SET status = 'in_repair' WHERE id = 1").run();
const broken = state();
check('the state he is looking at: back in the workshop, nothing left to pay', broken.status === 'in_repair' && broken.remaining === 0, JSON.stringify(broken));

// the fix he can do himself: press «تسليم» again
devices.changeStatus(1, 'delivered', null);
check('pressing «تسليم» puts it back to delivered', state().status === 'delivered', state().status);
check('the payment is still there, untouched', (db.prepare('SELECT COUNT(*) AS n FROM repair_payments WHERE repair_id = 1 AND deleted_at IS NULL').get() as { n: number }).n === 1);
const moneyAfter = c.services.treasury.postedForRepair(1);
check('and the drawer and the profit did NOT count it a second time', moneyAfter.capital === moneyBefore.capital && moneyAfter.profit === moneyBefore.profit, `before ${JSON.stringify(moneyBefore)} after ${JSON.stringify(moneyAfter)}`);
check('nothing is left to pay', state().remaining === 0, String(state().remaining));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
