// Run: npx tsx tests/sync_refusal_smoke.ts — a refusal of ONE row must not kill the exchange (Windows side of the same fix).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, isRowRejection } from '../backend/src/core/sync/merge';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'refusal-win-'));
const o = openDatabase({ path: path.join(tmp, 'db.sqlite'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = new NodeADb(o.db);

check('our own trigger refusal is a row refusal', isRowRejection(new Error('PROFIT_OVERDRAW: amount exceeds profit balance')));
check('so is a SQLite constraint text', isRowRejection(new Error('CHECK constraint failed: total >= 0')));
check('a real failure is not dressed up as a row refusal', !isRowRejection(new Error('database is locked')));

const r = await applyMergeBundle(db, { from: 'android', rows: {
  customers: [{ id: 1, name: 'محمد', phone: '0100' }],
  profit_transactions: [{ id: 2, kind: 'withdraw', amount: -50000, note: 'سحب', created_at: '2026-12-16T09:00:00Z' }],
} } as never);
check('the bundle did not fail', r !== null && r !== undefined);
check('the good row was applied', (o.db.prepare("SELECT COUNT(*) AS n FROM customers WHERE name = 'محمد'").get() as { n: number }).n === 1);
check('the refused row is held with a reason he can act on', (r.rejected ?? []).length === 1 && /رصيد الأرباح/.test((r.rejected ?? [])[0]?.why ?? ''), JSON.stringify(r.rejected));
check('and it is on the card', (o.db.prepare("SELECT COUNT(*) AS n FROM sync_conflict WHERE reason = 'rejected'").get() as { n: number }).n === 1);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
