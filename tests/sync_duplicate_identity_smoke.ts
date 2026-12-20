/**
 * 5,533: a balance movement was applied twice on one side. Two questions, answered here without a device:
 *   1. Is applying a change idempotent? The same change arriving twice — once by the exchange, once by the listener
 *      (both call applyDocuments) — must leave exactly one row and one apply marker.
 *   2. Can a duplicate that arrives as TWO documents (same amount, different uid) be caught? The merge only knows the
 *      identity the publisher gave it, so the answer tells us whether the double came from re-applying one change or
 *      from publishing one movement under two identities.
 * Run from the repo root: node --import tsx tests/sync_duplicate_identity_smoke.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyDocuments } from '../backend/src/core/sync/firestore';
import type { ChangeDocument } from '../backend/src/core/sync/firestoreClient';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-dup-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const openDb = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };
const phone = openDb('phone.db');
const pc = openDb('pc.db');
const a = new NodeADb(phone.db);

// the movement on the computer: a 5,533 deposit into the balance
pc.db.prepare("INSERT INTO capital_transactions (amount, kind, note) VALUES (5533, 'deposit', 'إيداع')").run();
const pcRow = pc.db.prepare('SELECT * FROM capital_transactions WHERE id = 1').get() as Record<string, unknown>;

const doc = (over: Partial<ChangeDocument> & { rowId: number; uid: string }): ChangeDocument => ({
  id: `pc-inst-${over.rowId}`, protocol: 2, generation: 1, authorUid: 'pc-uid', instance: 'pc-inst',
  seq: over.rowId, device: 'pc', tbl: 'capital_transactions', op: 'insert', at: '2026-12-17T10:00:00.000Z',
  row: JSON.stringify({ ...pcRow, id: over.rowId }), agreed: false, parents: '[]',
  base: JSON.stringify({ deleted: false, fields: {} }), changed: JSON.stringify(Object.keys(pcRow)),
  tombstone: false, acceptedAt: '', partial: false, ...over,
} as ChangeDocument);

const balanceRows = () => (phone.db.prepare("SELECT COUNT(*) AS n FROM capital_transactions WHERE amount = 5533").get() as { n: number }).n;
const balanceTotal = () => (phone.db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM capital_transactions').get() as { s: number }).s;
const appliedMarkers = () => (phone.db.prepare('SELECT COUNT(*) AS n FROM sync_applied_change').get() as { n: number }).n;

// ── 1. the same change, twice: the exchange applies it, then the listener delivers it again ────────────────────────
const first = doc({ rowId: 1, uid: 'uid-movement-1', id: 'pc-inst-1' });
const one = await applyDocuments(a, 'pc', [first]);
check('the exchange applies the movement once', balanceRows() === 1 && balanceTotal() === 5533, `rows=${balanceRows()} total=${balanceTotal()}`);
const again = await applyDocuments(a, 'pc', [first]); // the listener's own path: firestoreListen calls exactly this
check('the listener delivering the same change adds nothing', balanceRows() === 1 && balanceTotal() === 5533, `rows=${balanceRows()} total=${balanceTotal()}`);
check('and it is recognised as already applied, not applied again', appliedMarkers() === 1, `markers=${appliedMarkers()}`);
check('the merge reports the second delivery as already known', (again.result.unchanged + Object.values(again.result.updated).reduce((s, n) => s + n, 0)) === 0,
  JSON.stringify(again.result));

// ── 2. the same movement under two identities: what the app shows ───────────────────────────────────────────────────
const twin = doc({ rowId: 2, uid: 'uid-movement-2', id: 'pc-inst-2', seq: 2 });
await applyDocuments(a, 'pc', [twin]);
check('a second document with the same amount and a different uid is inserted as its own row', balanceRows() === 2, `rows=${balanceRows()}`);
check('so the balance the owner sees is doubled', balanceTotal() === 11066, `total=${balanceTotal()}`);
check('the apply guard cannot see it: two identities, two markers', appliedMarkers() === 2, `markers=${appliedMarkers()}`);
console.log('\nreading: an idempotent apply is already in place, so a 5,533 shown twice came in as two documents with two');
console.log('identities. That is a publisher/identity hole, not a re-apply in the exchange loop.');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
