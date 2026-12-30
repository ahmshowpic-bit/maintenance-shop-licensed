// Run: npx tsx tests/section_hash_smoke.ts — STEP 1 of the approved sync plan: a content hash per section.
//
// The comparison used to be row counts and per-bucket fingerprints over row IDENTITY for four of the seven covered tables.
// Two rows can change while the count stays the same, and an amount edited in place on a row both devices already hold was
// invisible: the pass reported «ran» with nothing to do, the counts matched, and the money stayed apart for hours. This
// proof makes the failure explicit: it changes one amount in place, changes no row count, and asserts the section hash
// catches it and names the section.
import assert from 'node:assert/strict';
import { makeWorld, claim, pairAndBootstrap } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { localBootstrap } from '../backend/src/core/sync/protocol';
import { localDigests, publishDigest, RECONCILE_TABLES, autoReconcile, PASS_STATUS_KEY } from '../backend/src/core/sync/autoReconcile';

const { pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد','01000000001')");
await pc.db.run("INSERT INTO capital_transactions (amount, kind, note) VALUES (2000000,'deposit','رأس المال')");
await pc.db.run("INSERT INTO capital_transactions (amount, kind, note) VALUES (-150000,'supplier_payment','مورد')");
await pc.db.run("INSERT INTO profit_transactions (amount, kind, note) VALUES (120000,'repair_collection','تحصيل')");
await pairAndBootstrap(pc, phone);
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);

const generation = (await localBootstrap(phone.db)).generation;
const hashes = async (d: typeof pc): Promise<Record<string, string>> => {
  await publishDigest(d.db, d.client, d.role, (await localBootstrap(d.db)).generation);
  const doc = await d.client.getDoc(`ledgerDigest/${d.role}`);
  const out: Record<string, string> = {};
  for (const tbl of RECONCILE_TABLES) out[tbl] = String(doc?.fields[`hash_${tbl}`] ?? '');
  return out;
};

// 1. Two devices that hold the same content agree on every section.
const pcHashes = await hashes(pc);
const phoneHashes = await hashes(phone);
assert.equal(pcHashes.capital_transactions, phoneHashes.capital_transactions, 'capital agrees after the transfer');
assert.equal(pcHashes.profit_transactions, phoneHashes.profit_transactions, 'profit agrees after the transfer');
for (const tbl of RECONCILE_TABLES) assert.ok(pcHashes[tbl] && pcHashes[tbl].length === 8, `${tbl} has a hash`);

// 2. An amount edited in place: the same rows, the same uids, the same counts.
const before = await phone.db.get<{ n: number; sum: number }>('SELECT COUNT(*) AS n, SUM(amount) AS sum FROM capital_transactions');
await phone.db.run('UPDATE capital_transactions SET amount = amount - 250000 WHERE amount > 0');
const after = await phone.db.get<{ n: number; sum: number }>('SELECT COUNT(*) AS n, SUM(amount) AS sum FROM capital_transactions');
assert.equal(after!.n, before!.n, 'the row count is unchanged — this is exactly the case counts cannot see');
assert.notEqual(after!.sum, before!.sum, 'the content changed');

// 3. The section hash catches it, and only that section.
const phoneAfter = await hashes(phone);
assert.notEqual(phoneAfter.capital_transactions, pcHashes.capital_transactions, 'the capital section hash differs');
assert.equal(phoneAfter.profit_transactions, pcHashes.profit_transactions, 'the profit section is untouched');
assert.equal(phoneAfter.repairs, pcHashes.repairs, 'the repairs section is untouched');

// 4. The pass names the section in its record, so the card and the export can say where the two devices disagree.
const pcDigest = await localDigests(pc.db);
assert.equal(pcDigest.capital_transactions.count, before!.n, 'the bucket digest still holds the same number of rows');
const result = await autoReconcile(pc.db, pc.client, 'pc', generation);
assert.equal(result.skipped, undefined, `the pass ran (skipped=${result.skipped})`);
const record = JSON.parse(String((await pc.db.get<{ value: string }>(
  "SELECT value FROM settings WHERE key = ?", PASS_STATUS_KEY))?.value ?? '{}')) as { differingSections?: string[] };
assert.ok(Array.isArray(record.differingSections), 'the record carries the differing sections');
assert.ok(record.differingSections!.includes('capital_transactions'), `names capital (got ${record.differingSections})`);
assert.ok(!record.differingSections!.includes('repairs'), 'does not name repairs');

console.log('PASS section hashes agree on equal content, catch an in-place edit that leaves the row count alone, and name the section');
