// Run: npx tsx tests/repair_transfer_smoke.ts — the pull's rules, proven before it is wired to anything:
// a request names rows and never a whole table, a malformed or hostile request is refused whole, and the rows an
// answer carries are the requested ones only — applied twice they are the same rows, which is what protects the
// owner's data if a pass is interrupted mid-apply.
import assert from 'node:assert/strict';
import {
  REPAIR_MAX_UIDS, buildRepairRequest, parseRepairRequest, repairRequestPath, repairGeneration, isRepairGeneration,
  rowsForRepair, repairOutcome, derivedOnlyText, missingFromMine, writeRepairRequests,
} from '../backend/src/core/sync/repairTransfer';

let checks = 0;
const ok = (cond: boolean, what: string) => { assert.ok(cond, what); checks++; };

// A request is per table and bucket, deduplicated, and validated.
const req = buildRepairRequest({ tbl: 'repairs', bucket: 3, uids: ['a1', 'a1', 'b2'], generation: 7 });
ok(req.uids.length === 2, 'duplicate uids collapse: one row asked for once');
ok(repairRequestPath('pc', 'repairs', 3) === 'repairRequests/pc/repairs-3', 'request path is per table and bucket');

// It refuses rather than writes something the peer would have to guess at.
for (const bad of [
  { tbl: 'users', bucket: 1, uids: ['a1'], generation: 7 },
  { tbl: 'repairs', bucket: -1, uids: ['a1'], generation: 7 },
  { tbl: 'repairs', bucket: 1, uids: [], generation: 7 },
  { tbl: 'repairs', bucket: 1, uids: ['a 1'], generation: 7 },
  { tbl: 'repairs', bucket: 1, uids: Array.from({ length: REPAIR_MAX_UIDS + 1 }, (_, i) => `u${i}`), generation: 7 },
  { tbl: 'repairs', bucket: 1, uids: ['a1'], generation: 0 },
]) {
  let threw = false;
  try { buildRepairRequest(bad); } catch { threw = true; }
  ok(threw, `refused: ${JSON.stringify(bad).slice(0, 60)}`);
}

// A document read off the wire is refused whole, never partly honoured.
ok(parseRepairRequest(null) === null, 'no document, no request');
ok(parseRepairRequest({ tbl: 'users', bucket: 1, generation: 7, uids: ['a1'] }) === null, 'unknown table refused');
ok(parseRepairRequest({ tbl: 'repairs', bucket: 1, generation: 7, uids: ['a1', 'b 2'] }) === null, 'one bad uid refuses the request');
const parsed = parseRepairRequest({ tbl: 'repairs', bucket: 1, generation: 7, uids: JSON.stringify(['a1', 'b2']) });
ok(parsed !== null && parsed.uids.length === 2 && parsed.tbl === 'repairs', 'a well-formed request parses');

// The answer carries the requested rows and nothing else; twice is the same answer.
const mine = [{ uid: 'a1', v: 1 }, { uid: 'b2', v: 2 }, { uid: 'c3', v: 3 }];
const once = rowsForRepair(mine, ['a1', 'c3']);
const twice = rowsForRepair(rowsForRepair(mine, ['a1', 'c3']).concat(rowsForRepair(mine, ['a1', 'c3'])), ['a1', 'c3']);
ok(once.length === 2 && once.every((r) => r.uid !== 'b2'), 'only the requested rows travel');
ok(JSON.stringify(once) === JSON.stringify(twice.filter((r, i) => twice.findIndex((x) => x.uid === r.uid) === i)),
  'applying the same rows twice is the same state');

// A repair transfer can never be mistaken for the whole shop.
ok(isRepairGeneration(repairGeneration(4)) && repairGeneration(4) === 'repair-4', 'repair generations are named');
ok(!isRepairGeneration('12'), 'a whole-shop generation is not a repair');

// The record names what happened, and the card says why a derived difference stays.
const out = repairOutcome({ requested: 5, received: 4, applied: 4, refused: 0, stillMissing: ['z9', 'z9'] });
ok(out.stillMissing.length === 1, 'still-missing uids are deduplicated');
ok(derivedOnlyText(['items']).includes('items'), 'a derived-only difference is named in his language');
ok(derivedOnlyText([]) === '', 'no derived difference, no sentence');

// What the pass asks for: exactly the peer's rows this device does not hold, deduplicated, junk refused.
ok(JSON.stringify(missingFromMine(['a1', 'b2', 'a1'], ['b2'])) === JSON.stringify(['a1']), 'asks only for what it lacks');
ok(missingFromMine(['a1', 'bad uid', 'c3'], []).join(',') === 'a1,c3', 'a uid that is not a token is never asked for');
ok(missingFromMine(['x'], ['x']).length === 0, 'nothing to ask when the peer has nothing new');

// The request actually written, and the count that goes into the pass record.
const written: Array<{ path: string; fields: Record<string, unknown> }> = [];
const fakeClient = { patchDoc: async (p: string, f: Record<string, string | number | boolean | null>) => { written.push({ path: p, fields: f }); return {}; } };
const asked = await writeRepairRequests(fakeClient, 'pc',
  [{ tbl: 'repairs', bucket: 2, uids: ['a1', 'a1', 'b2'] }, { tbl: 'items', bucket: 5, uids: [] }], 7, '2026-12-30T21:00:00.000Z');
ok(asked === 2, 'one row asked for once, and the empty ask contributes nothing');
ok(written.length === 1, 'the empty ask is not written at all');
ok(written[0]!.path === 'repairRequests/pc/repairs-2', 'the request is per table and bucket');
ok(String(written[0]!.fields.uids) === JSON.stringify(['a1', 'b2']), 'the request names the rows, deduplicated');
ok(parseRepairRequest(written[0]!.fields as never)?.uids.length === 2, 'what is written is what the peer can parse');

// A device that is offline keeps the request; the same ask twice is the same document.
const again = await writeRepairRequests(fakeClient, 'pc', [{ tbl: 'repairs', bucket: 2, uids: ['a1', 'b2'] }], 7, '2026-12-30T21:06:00.000Z');
ok(again === 2 && written.length === 2 && written[1]!.path === written[0]!.path, 'the same ask twice is one document, refreshed');

console.log(`repair_transfer_smoke: ${checks} checks passed`);
