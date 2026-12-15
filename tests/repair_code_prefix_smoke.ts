// Run: npx tsx tests/repair_code_prefix_smoke.ts — the code on a new repair says which machine wrote it.
//
// The phone has stamped MB- on its repairs since the prefixes existed; this program never wrote code_prefix at all, so
// every repair made here was stamped legacy and showed DV- forever. This pins both halves of the rule and the fact that
// the rows already in his database are left exactly as they are.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildContainer } from '../backend/src/container';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { displayDeviceCode, PREFIX_ANDROID, PREFIX_DESKTOP } from '../shared/deviceCode';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'code-prefix-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');

const boot = (name: string, codePrefix?: 'MB' | 'PC') => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  const c = buildContainer({ db: o.db, capabilities: caps, ...(codePrefix ? { codePrefix } : {}) });
  return { db: o.db, c };
};
const row = (db: ReturnType<typeof openDatabase>['db'], id?: number) =>
  (id === undefined
    ? db.prepare('SELECT device_code, code_prefix, code_number FROM repairs ORDER BY id DESC LIMIT 1').get()
    : db.prepare('SELECT device_code, code_prefix, code_number FROM repairs WHERE id = ?').get(id)) as { device_code: string; code_prefix: string | null; code_number: number | null };

// ---- this program (the default): PC-
const pc = boot('pc.db');
const made = pc.c.services.devices.create({ customer: { name: 'محمد', phone: '0100' }, deviceModel: 'A51', problem: 'شاشة', parts: [], laborCost: 50000, discount: 0, paidNow: 0, status: 'in_repair' }) as { data: { id: number } };
const r1 = row(pc.db);
check('a repair made here records the platform that wrote it', r1.code_prefix === 'PC', JSON.stringify(r1));
check('and the number it was given', r1.code_number === 1, String(r1.code_number));
check('the stored code keeps its DV- shape (the column CHECK)', /^DV-\d{4}$/.test(r1.device_code), r1.device_code);
check('so the owner sees PC-0001, not DV-0001', displayDeviceCode(r1.device_code, r1.code_prefix, r1.code_number) === 'PC-0001', displayDeviceCode(r1.device_code, r1.code_prefix, r1.code_number));
check('the prefix the container passes by default is the desktop one', PREFIX_DESKTOP === 'PC');

// ---- the phone's rule, unchanged
const ph = boot('ph.db', 'MB');
const madePhone = ph.c.services.devices.create({ customer: { name: 'سيد', phone: '0101' }, deviceModel: 'X626B', problem: 'بطارية', parts: [], laborCost: 50000, discount: 0, paidNow: 0, status: 'in_repair' }) as { data: { id: number } };
const r2 = row(ph.db);
check('the phone stamps MB- through the same code', displayDeviceCode(r2.device_code, r2.code_prefix, r2.code_number) === 'MB-0001', JSON.stringify(r2));
check('and the two platforms share the prefix list', PREFIX_ANDROID === 'MB');

// ---- a row that was already there with no prefix is not rewritten
const legacy = boot('legacy.db');
legacy.db.prepare("INSERT INTO customers (name, phone) VALUES ('قديم','0102')").run();
legacy.db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, labor_cost, total, status) VALUES (1,'DV-0042',1,0,0,'in_repair')").run();
const r3 = row(legacy.db, 1);
check('an existing row keeps its NULL prefix', r3.code_prefix === null && r3.code_number === null, JSON.stringify(r3));
check('and keeps showing the DV- code that is printed on its sticker', displayDeviceCode(r3.device_code, r3.code_prefix, r3.code_number) === 'DV-0042', displayDeviceCode(r3.device_code, r3.code_prefix, r3.code_number));

// ---- the counter is shared, so a new row never reuses a number the legacy row already shows
legacy.db.prepare("UPDATE sequences SET value = 42 WHERE name = 'device_code'").run();
legacy.db.prepare("UPDATE sequences SET value = 1 WHERE name = 'repair_number'").run();   // the legacy row above used #1
const after = legacy.c.services.devices.create({ customer: { name: 'قديم', phone: '0102' }, deviceModel: 'Y', problem: 'ز', parts: [], laborCost: 1000, discount: 0, paidNow: 0, status: 'in_repair' }) as { data: { id: number } };
const r4 = row(legacy.db);
check('a new repair continues the same counter', r4.code_number === 43, String(r4.code_number));
check('and shows PC-0043 next to the legacy DV-0042', displayDeviceCode(r4.device_code, r4.code_prefix, r4.code_number) === 'PC-0043', displayDeviceCode(r4.device_code, r4.code_prefix, r4.code_number));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
