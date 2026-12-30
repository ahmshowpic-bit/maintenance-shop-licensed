// Run: npx tsx tests/digest_regressions_smoke.ts
//
// Regression case 4 from the review, on the current code:
//   - two devices with the same row identities but one amount changed must produce DIFFERENT fingerprints;
//   - the difference must name the section, not just «they differ»;
//   - after the repair the fingerprints must be equal again;
//   - and the same values in a different row order must NOT produce a false mismatch, because a fingerprint that depended
//     on order would fail that — and would send two devices chasing a difference that does not exist.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { digestDatabase } from '../backend/src/core/sync/canonical';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return o;
};

// Two devices holding the same two repairs, typed in the opposite order, with identical values.
const seed = (o: ReturnType<typeof open>, reverse: boolean) => {
  const c = Number(o.db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل','')").run().lastInsertRowid);
  const rows = [
    [11, 'DV-0011', 50000], [12, 'DV-0012', 70000],
  ] as const;
  const ordered = reverse ? [...rows].reverse() : rows;
  for (const [n, code, total] of ordered) {
    o.db.prepare(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total,
      status, received_at) VALUES (?,?,?,?, 'x689', 'شاشة', ?, ?, 'ready', '2026-12-29T10:00:00.000Z')`).run(n, code, n, c, total, total);
  }
  // The identities must match across devices, or this would be testing uid generation rather than content.
  o.db.prepare("UPDATE sync_uid SET uid = 'uid-customer-1' WHERE tbl = 'customers'").run();
  for (const code of ['DV-0011', 'DV-0012']) {
    o.db.prepare("UPDATE sync_uid SET uid = ? WHERE tbl = 'repairs' AND local_id = (SELECT id FROM repairs WHERE device_code = ?)")
      .run(`uid-${code}`, code);
  }
};

const a = open('a.db');
const b = open('b.db');
seed(a, false);
seed(b, true);

const da = await digestDatabase(new NodeADb(a.db));
const db2 = await digestDatabase(new NodeADb(b.db));
check('the same values typed in a different order give the SAME fingerprint',
  da.repairs!.digest === db2.repairs!.digest, `${da.repairs!.digest.slice(0, 12)} vs ${db2.repairs!.digest.slice(0, 12)}`);
check('and the same count', da.repairs!.count === db2.repairs!.count, `${da.repairs!.count} vs ${db2.repairs!.count}`);

// One amount changed in place on device B: the row identity is untouched, only the money moved.
b.db.prepare("UPDATE repairs SET total = 55000, labor_cost = 55000 WHERE device_code = 'DV-0011'").run();
const db3 = await digestDatabase(new NodeADb(b.db));
check('one amount changed in place changes the fingerprint', da.repairs!.digest !== db3.repairs!.digest);
check('and the row count still matches — the count alone would have missed it', da.repairs!.count === db3.repairs!.count);
// Only the tables whose identities were aligned across the two devices can be compared: the seed rows of categories and
// shop_profile are given random identities by each database, which is a fact about the fixture, not about the shop.
const differing = ['repairs', 'customers'].filter((t) => da[t]!.digest !== db3[t]!.digest);
check('the difference names the section that moved', differing.length === 1 && differing[0] === 'repairs', differing.join(','));

// The repair: B takes A's value back.
b.db.prepare("UPDATE repairs SET total = 50000, labor_cost = 50000 WHERE device_code = 'DV-0011'").run();
const db4 = await digestDatabase(new NodeADb(b.db));
check('after the repair the fingerprints are equal again', da.repairs!.digest === db4.repairs!.digest);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
