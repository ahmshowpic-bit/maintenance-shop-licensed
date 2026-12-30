// Run: npx tsx tests/no_waiting_phone_changes_smoke.ts
//
// «انتظار تغييرات الهاتف» was a state the phone could sit in for ever. It existed because adopting used to wipe the phone
// first, so the phone's own unsent work had to be flushed before it could be destroyed. Nothing is wiped any more, so the
// state is unreachable by construction — and this proof pins that: a seed-only phone with work of its own waiting to be
// sent adopts, its own work is still there afterwards, and the snapshot's rows land beside it.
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nowait-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: caps });
const db = new NodeADb(opened.db);
const raw = opened.db;
raw.prepare('UPDATE sync_bootstrap SET generation = 8 WHERE id = 1').run();

// The phone's own work: a rename of a system category, which has not been sent yet. System categories are exempt from the
// seed-only test, so this device is still allowed to adopt — and its rename must survive the adoption.
const cat = raw.prepare('SELECT id FROM categories WHERE is_system = 1 LIMIT 1').get() as { id: number } | undefined;
if (cat) raw.prepare("UPDATE categories SET name = name || ' ✓' WHERE id = ?").run(cat.id);
const pendingBefore = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL'))!.n;
check('the phone has work of its own waiting to be sent', pendingBefore > 0, `${pendingBefore} entry(ies)`);

const body = JSON.stringify([{ tbl: 'capital_transactions', row: { id: 1, kind: 'deposit', amount: 7000, note: '' } }]);
const chunks = [{ id: 'c0', digest: sha256Hex(body), encoding: 'identity', rows: 1 }];
const client = {
  getDoc: async (p: string) => {
    if (p === 'bootstrap/8') return { fields: { ready: true, cutoffSeq: 4, pcInstance: 'pc-1', phoneInstance: 'ph-1',
      createdAt: '2026-12-29T09:00:00.000Z', chunks: JSON.stringify(chunks), tables: '{}' } };
    if (p === 'bootstrap/8/chunks/c0') return { fields: { body, encoding: 'identity' } };
    return null;
  },
  patchDoc: async () => ({ fields: {} }),
} as unknown as FirestoreClient;

const progress = await downloadBootstrap(db, client, 'phone-uid', {});
check('the phone does not sit in «انتظار تغييرات الهاتف»', progress.detail !== 'waiting-phone-changes', String(progress.detail));
check('and the snapshot’s row landed', (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM capital_transactions'))!.n === 1);
const pendingAfter = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL'))!.n;
check('the phone’s own unsent work is still waiting to be sent', pendingAfter >= pendingBefore, `${pendingBefore} → ${pendingAfter}`);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
