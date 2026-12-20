/**
 * DV-0156: both devices changed the same field and no conflict window appeared.
 *
 * The conflict table's own purpose (migration 023) is to hold a row both devices changed aside instead of deciding for the
 * owner, and `reason = 'changed-here'` exists in the schema for exactly that. This proof drives the real case:
 *   1. the row exists on both devices (a clean merge, so a baseline exists);
 *   2. he edits it here, the change is not accepted by Firestore yet;
 *   3. the other device edits the same field, its change is not accepted yet either;
 *   4. the other device's row arrives.
 * Expected: a question is filed, the live row keeps his value until he answers, and the answer applies the other version.
 * A change Firestore HAS accepted is a different case, and keeps the deterministic rule: first accepted wins, logged.
 * Run from the repo root: node --import tsx tests/sync_conflict_both_sides_smoke.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, MERGE_ORDER, type MergeBundle } from '../backend/src/core/sync/merge';
import { openConflicts, openConflictCount, resolveConflict } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-bothsides-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const openDb = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };

const dump = (db: Database.Database): MergeBundle => {
  const rows: MergeBundle['rows'] = {};
  for (const t of MERGE_ORDER) rows[t] = db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[];
  return { from: 'computer', rows };
};
const seed = (db: Database.Database): void => {
  db.prepare("INSERT INTO categories (name) VALUES ('قطع')").run();
  db.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity) VALUES ('شاشة','شاشة',1,90000,60000,0)").run();
  db.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
  db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, parts_total, labor_cost, discount, total, status) VALUES (1,'DV-0001',1,90000,20000,0,110000,'in_repair')").run();
};

/** One pair: a phone database holding the row, and a computer database holding the same row from a clean merge. */
const pair = async (name: string) => {
  const P = openDb(`${name}-phone.db`); const C = openDb(`${name}-pc.db`);
  seed(C.db);
  const phone = new NodeADb(P.db);
  await applyMergeBundle(phone, dump(C.db));
  const row = P.db.prepare('SELECT * FROM repairs WHERE repair_number = 1').get() as { id: number; labor_cost: number };
  const uid = (P.db.prepare("SELECT uid FROM sync_uid WHERE tbl = 'repairs' AND local_id = ?").get(row.id) as { uid: string }).uid;
  return { P, C, phone, localId: row.id, uid };
};

// ── 1. neither side's change accepted yet: this is the window that showed nothing ────────────────────────────────
{
  const { P, C, phone, localId, uid } = await pair('nobase');
  P.db.prepare("UPDATE repairs SET labor_cost = 25000, total = 115000 WHERE id = ?").run(localId); // his edit, not accepted
  C.db.prepare("UPDATE repairs SET labor_cost = 30000, total = 120000 WHERE repair_number = 1").run(); // the other device's
  const pcRow = C.db.prepare('SELECT * FROM repairs WHERE repair_number = 1').get() as Record<string, unknown>;
  const arriving = (extra: Record<string, unknown>): MergeBundle => ({
    from: 'pc',
    rows: { repairs: [{ ...pcRow, __uid: uid, __author: 'pc', __seq: 20, __changed: ['labor_cost', 'total'], ...extra }] },
  });
  const before = (P.db.prepare('SELECT labor_cost FROM repairs WHERE id = ?').get(localId) as { labor_cost: number }).labor_cost;
  const out = await applyMergeBundle(phone, arriving({}));
  const after = (P.db.prepare('SELECT labor_cost FROM repairs WHERE id = ?').get(localId) as { labor_cost: number }).labor_cost;
  const count = await openConflictCount(phone);
  check('both sides changed the same field and nothing is accepted yet: a question is filed', count === 1, `conflicts=${count} mergeConflicts=${JSON.stringify(out.conflicts)}`);
  check('his value stays on the live row until he answers', after === before && after === 25000, `before=${before} after=${after}`);
  const open = await openConflicts(phone);
  const one = open[0];
  check('the question names the field and both values', !!one && one.reason === 'changed-here'
    && one.fields.some((f) => f.column === 'labor_cost' && Number(f.local) === 25000 && Number(f.remote) === 30000),
    JSON.stringify(one?.fields ?? []));
  if (one) {
    await resolveConflict(phone, one.id, 'remote');
    const answered = (P.db.prepare('SELECT labor_cost FROM repairs WHERE id = ?').get(localId) as { labor_cost: number }).labor_cost;
    check('his answer «take the other device’s version» applies it', answered === 30000, `labor_cost=${answered}`);
    check('and the question is closed', (await openConflictCount(phone)) === 0);
  }
  const again = await applyMergeBundle(phone, arriving({}));
  check('the same arrival does not ask again', (await openConflictCount(phone)) === 0, JSON.stringify(again.conflicts));
}

// ── 2. the other device's change WAS accepted by Firestore: still a question, never a silent replacement ────────
{
  const { P, C, phone, localId, uid } = await pair('accepted');
  P.db.prepare("UPDATE repairs SET labor_cost = 25000, total = 115000 WHERE id = ?").run(localId);
  C.db.prepare("UPDATE repairs SET labor_cost = 30000, total = 120000 WHERE repair_number = 1").run();
  const pcRow = C.db.prepare('SELECT * FROM repairs WHERE repair_number = 1').get() as Record<string, unknown>;
  await applyMergeBundle(phone, {
    from: 'pc',
    rows: { repairs: [{ ...pcRow, __uid: uid, __author: 'pc', __seq: 21, __changed: ['labor_cost', 'total'], __acceptedAt: '2026-12-17T10:00:00.000Z' }] },
  });
  const after = (P.db.prepare('SELECT labor_cost FROM repairs WHERE id = ?').get(localId) as { labor_cost: number }).labor_cost;
  const asked = await openConflictCount(phone);
  check('an accepted incoming change is a question too, not a silent replacement', asked === 1 && after === 25000, `conflicts=${asked} labor_cost=${after}`);
  const q = (await openConflicts(phone))[0];
  if (q) {
    await resolveConflict(phone, q.id, 'remote');
    const answered = (P.db.prepare('SELECT labor_cost FROM repairs WHERE id = ?').get(localId) as { labor_cost: number }).labor_cost;
    check('answering it takes the other device’s version and both sides agree again', answered === 30000 && (await openConflictCount(phone)) === 0, `labor_cost=${answered}`);
  }
}

// ── 3. a computed column is never a question, and an answer never stamps the other device's computed figure ────────
// quantity and paid_amount are DERIVED: this device computes them from the movements it holds, so they are not opinions
// to choose between. If a question could carry one, answering it would overwrite a stock count or a paid amount with the
// other device's arithmetic — two devices disagreeing about what he owes a supplier, which is the worst bug there is.
{
  const { P, C, phone } = await pair('derived');
  const itemId = (P.db.prepare("SELECT id FROM items WHERE name = 'شاشة'").get() as { id: number }).id;
  const itemUid = (P.db.prepare("SELECT uid FROM sync_uid WHERE tbl = 'items' AND local_id = ?").get(itemId) as { uid: string }).uid;
  P.db.prepare('UPDATE items SET quantity = 7, sell_price = 95000 WHERE id = ?').run(itemId);       // his price, this device's count
  C.db.prepare('UPDATE items SET quantity = 99, sell_price = 99000 WHERE name = ?').run('شاشة');     // the other device's
  const pcItem = C.db.prepare('SELECT * FROM items WHERE name = ?').get('شاشة') as Record<string, unknown>;
  await applyMergeBundle(phone, {
    from: 'pc',
    rows: { items: [{ ...pcItem, __uid: itemUid, __author: 'pc', __seq: 30, __changed: ['sell_price', 'quantity'] }] },
  });
  const q = (await openConflicts(phone))[0];
  check('a computed column never becomes part of the question', !!q && !q.fields.some((f) => f.column === 'quantity'),
    JSON.stringify(q?.fields ?? []));
  check('the typed field he changed is the one he is asked about', !!q && q.fields.some((f) => f.column === 'sell_price'),
    JSON.stringify(q?.fields ?? []));
  if (q) {
    await resolveConflict(phone, q.id, 'remote');
    const now = P.db.prepare('SELECT quantity, sell_price FROM items WHERE id = ?').get(itemId) as { quantity: number; sell_price: number };
    check('answering it takes his chosen price', now.sell_price === 99000, JSON.stringify(now));
    check('and leaves this device\'s computed count alone', now.quantity === 7, JSON.stringify(now));
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
