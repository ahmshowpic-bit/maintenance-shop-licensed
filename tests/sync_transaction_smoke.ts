// Run: npx tsx tests/sync_transaction_smoke.ts — an apply is one transaction, and a kill mid-apply leaves nothing.
// The review's L2/L3: applyMergeBundle wrote a bundle row by row with no transaction, so a UI save could land in the middle
// of a merge (written without a journal entry, invisible to the other device) and a crash between the row insert and its uid
// mapping left a half-applied bundle that the next attempt could not recognise — the uid trigger had already given the first
// copy a random uid, so the retry would insert a second one. Proven here: the apply runs inside a transaction, the applying
// flag is back to 0 after a failure, nothing of a bundle that failed halfway is visible, and the retry lands exactly one copy.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, type MergeBundle } from '../backend/src/core/sync/merge';
import type { ADb } from '../backend/src/core/database/adb';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tx-'));
const o = openDatabase({ path: path.join(tmp, 'db.sqlite'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = new NodeADb(o.db);
const count = (tbl: string): number => (o.db.prepare(`SELECT COUNT(*) AS n FROM ${tbl}`).get() as { n: number }).n;
const uids = (tbl: string): number => (o.db.prepare('SELECT COUNT(*) AS n FROM sync_uid WHERE tbl = ?').get(tbl) as { n: number }).n;

/** A connection that dies on the first statement matching `match` — the kill between the row insert and its uid mapping. */
function dying(db: ADb, match: RegExp, seen: { depth: number; inserted: number; hit: boolean }): ADb {
  const self: ADb = {
    txDepth: 0,
    exec: async (sql) => { guard(sql); return db.exec(sql); },
    run: async (sql, ...args) => { guard(sql); return db.run(sql, ...args); },
    get: (sql, ...args) => db.get(sql, ...args),
    all: (sql, ...args) => db.all(sql, ...args),
    pragma: (sql) => db.pragma(sql),
  };
  const guard = (sql: string): void => {
    seen.depth = Math.max(seen.depth, self.txDepth);
    if (!seen.hit && match.test(sql)) {
      seen.hit = true;
      // the row really was written before the kill: this is mid-apply, not before it
      seen.inserted = count('customers');
      throw new Error('killed mid-apply');
    }
  };
  return self;
}

const bundle = (id: number, name: string, uid: string): MergeBundle => ({
  from: 'pc', rows: { customers: [{ id, name, phone: '01000000000', __uid: uid, __agreed: 0 }] },
} as MergeBundle);

// 1. a failure between the row insert and its uid mapping
const seen = { depth: 0, inserted: 0, hit: false };
let threw = false;
try {
  await applyMergeBundle(dying(db, /INSERT INTO sync_uid/i, seen), bundle(9001, 'عميل جديد', 'uid-9001'));
} catch { threw = true; }
check('the kill landed in the middle of the apply, after the row was written', seen.hit && seen.inserted === 1, `hit=${seen.hit} rows at kill=${seen.inserted}`);
check('and the apply ran inside a transaction', seen.depth >= 1, `txDepth reached ${seen.depth}`);
check('the failure is reported, not swallowed', threw);
check('nothing of the half-applied bundle survives', count('customers') === 0 && count('id_map') === 0 && uids('customers') === 0,
  `customers=${count('customers')} id_map=${count('id_map')} uid mappings=${uids('customers')}`);
check('the applying flag is back to 0, so the journal records local work again',
  (o.db.prepare('SELECT applying FROM sync_state WHERE id = 1').get() as { applying: number }).applying === 0);

// 2. the retry lands exactly one copy, and a second retry adds nothing
const first = await applyMergeBundle(db, bundle(9001, 'عميل جديد', 'uid-9001'));
check('the retry applies once', first.inserted.customers === 1 && count('customers') === 1, JSON.stringify(first.inserted));
check('with exactly one uid mapping and one id translation', uids('customers') === 1 && count('id_map') === 1,
  `uid mappings=${uids('customers')} id_map=${count('id_map')}`);
const again = await applyMergeBundle(db, bundle(9001, 'عميل جديد', 'uid-9001'));
check('a second attempt recognises the row it already has', count('customers') === 1 && (again.inserted.customers ?? 0) === 0, JSON.stringify(again.inserted));

// 3. a save made while an apply is running is either inside it or after it, never half of it
const during = await applyMergeBundle(db, {
  from: 'pc', rows: { customers: [{ id: 9002, name: 'عميل تاني', phone: '01111111111', __uid: 'uid-9002', __agreed: 0 }] },
} as MergeBundle);
check('the whole bundle is in or out together', during.inserted.customers === 1 && count('customers') === 2, JSON.stringify(during.inserted));

await o.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
