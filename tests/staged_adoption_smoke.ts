// Run: npx tsx tests/staged_adoption_smoke.ts
//
// An adoption stages its rows and applies the whole batch in one transaction. This proof stops an adoption halfway (one
// chunk of two) and asserts the shop has not changed at all — the live tables are exactly as they were — then completes it
// and asserts the rows land.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { downloadBootstrap } from '../backend/src/core/sync/protocol';
import { sha256Hex } from '../backend/src/core/sync/sha256';
import type { FirestoreClient } from '../backend/src/core/sync/firestoreClient';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adopt-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: caps });
const db = new NodeADb(opened.db);
const raw = opened.db;
raw.prepare('UPDATE sync_bootstrap SET generation = 7 WHERE id = 1').run();

// A seed-only device: no shop data of its own, so it is allowed to adopt.
// The first chunk carries a drawer movement: a row with no parent, so it is the clearest witness of whether the first
// chunk was applied to the live shop or only staged.
const bodies = [
  JSON.stringify([{ tbl: 'capital_transactions', row: { id: 1, kind: 'deposit', amount: 5000, note: '' } }]),
  JSON.stringify([{ tbl: 'customers', row: { id: 1, name: 'عميل من الكمبيوتر', phone: '' } }]),
];
const chunks = bodies.map((body, i) => ({ id: `c${i}`, digest: sha256Hex(body), encoding: 'identity', rows: 1 }));
const manifest = {
  generation: 7, cutoffSeq: 3, pcInstance: 'pc-1', phoneInstance: 'ph-1', ready: true,
  createdAt: '2026-12-29T09:00:00.000Z', chunks, tables: {},
};
const client = {
  getDoc: async (p: string) => {
    if (p === 'bootstrap/7') return { fields: { ready: true, cutoffSeq: 3, pcInstance: 'pc-1', phoneInstance: 'ph-1',
      createdAt: manifest.createdAt, chunks: JSON.stringify(chunks), tables: '{}' } };
    const m = /^bootstrap\/7\/chunks\/(c\d)$/.exec(p);
    if (m) { const i = Number(m[1].slice(1)); return { fields: { body: bodies[i], encoding: 'identity' } }; }
    return null;
  },
  patchDoc: async () => ({ fields: {} }),
} as unknown as FirestoreClient;

const first = await downloadBootstrap(db, client, 'phone-uid', { maxChunks: 1 });
check('the adoption stops after one chunk of two', first.state === 'bootstrapping' && first.detail === 'interrupted',
  `${first.state}/${first.detail}`);
check('and the shop has not changed at all',
  (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM capital_transactions'))!.n === 0,
  `${(await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM capital_transactions'))!.n} movement(s) in the live shop`);
const staged = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_adopt_stage WHERE generation = 7'))!.n;
check('the chunk that arrived is staged, not applied', staged === 1, `${staged} staged row(s)`);

const second = await downloadBootstrap(db, client, 'phone-uid', {});
check('the second pass completes the transfer', (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_adopt_stage WHERE generation = 7'))!.n === 0,
  `stage cleared (state ${second.state}/${second.detail})`);
check('and the rows are now in the shop',
  (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM capital_transactions'))!.n === 1,
  `${(await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM capital_transactions'))!.n} movement(s)`);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
