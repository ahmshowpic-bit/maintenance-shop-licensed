// Run: npx tsx tests/section_refetch_smoke.ts
//
// A section that does not match the manifest is RE-FETCHED by name. The transfer is not restarted, nothing is cleared, and
// the owner's rows stay exactly where they are: only the chunk records that carry the mismatched table are dropped, so the
// next pass downloads those chunks again and re-applies them through the same merge.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { refetchSection } from '../backend/src/core/sync/protocol';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'refetch-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: caps });
const db = new NodeADb(opened.db);
const raw = opened.db;

const customerId = Number(raw.prepare("INSERT INTO customers (name, phone) VALUES ('عميل','')").run().lastInsertRowid);
raw.prepare(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total,
  status, received_at) VALUES (5,'DV-0005',5,?,'x689','شاشة',1000,1000,'ready','2026-12-29T10:00:00.000Z')`).run(customerId);

const gen = 9;
raw.prepare('INSERT INTO sync_bootstrap_chunk (generation, chunk_id) VALUES (?, ?)').run(gen, 'c-repairs');
raw.prepare('INSERT INTO sync_bootstrap_chunk (generation, chunk_id) VALUES (?, ?)').run(gen, 'c-customers');
const manifest = {
  generation: gen, cutoffSeq: 1, pcInstance: 'pc', phoneInstance: 'ph', ready: true, createdAt: '2026-12-29T09:00:00.000Z',
  chunks: [
    { id: 'c-repairs', digest: 'x', encoding: 'identity', rows: 1, sections: ['repairs'] },
    { id: 'c-customers', digest: 'y', encoding: 'identity', rows: 1, sections: ['customers'] },
  ],
  tables: {},
} as never;

const ok = await refetchSection(db, gen, manifest, 'repairs');
check('the mismatched section is re-fetched', ok);
const left = (await db.all<{ chunk_id: string }>('SELECT chunk_id FROM sync_bootstrap_chunk WHERE generation = ?', gen)).map((r) => r.chunk_id);
check('only the chunk carrying that section is dropped', left.length === 1 && left[0] === 'c-customers', left.join(','));
check('the owner’s repair is untouched', (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM repairs WHERE device_code = 'DV-0005'"))!.n === 1);
check('and nothing else was cleared', (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM customers'))!.n === 1);

await refetchSection(db, gen, manifest, 'repairs');
const third = await refetchSection(db, gen, manifest, 'repairs');
check('a section that keeps failing stops after two attempts', third === false, String(third));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
