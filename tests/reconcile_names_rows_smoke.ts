/**
 * A pass must name the rows that differ, and a clean pass must say so in words.
 *
 * He asked for the 980 rows and cannot produce an export; the pass already knows the identities, so it has to say them.
 * And silence has cost this shop all evening: a pass that finds nothing must say «مفيش صفوف مختلفة», not print nothing.
 */
import assert from 'node:assert/strict';
import { differingRowSample, differingByTableCounts, differingRowsSummary, DIFFERING_SAMPLE_PER_SIDE } from '../backend/src/core/sync/autoReconcile';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = ''): void => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const repairs = Array.from({ length: 25 }, (_, i) => ({ tbl: 'capital_transactions', rowUid: `a${i}` }));
const asks = [{ tbl: 'profit_transactions' as const, bucket: 3, uids: Array.from({ length: 40 }, (_, i) => `b${i}`) }];

const sample = differingRowSample(repairs, asks);
check('the sample is capped per side', sample.filter((r) => r.side === 'here').length === DIFFERING_SAMPLE_PER_SIDE
  && sample.filter((r) => r.side === 'there').length === DIFFERING_SAMPLE_PER_SIDE, `${sample.length} rows`);
check('both directions are kept', sample.some((r) => r.side === 'here') && sample.some((r) => r.side === 'there'));
check('the table travels with the row', sample.find((r) => r.side === 'there')?.tbl === 'profit_transactions');

const counts = differingByTableCounts(repairs, asks);
check('counts are per table, both directions', counts.length === 2
  && counts.find((c) => c.tbl === 'capital_transactions')?.here === 25
  && counts.find((c) => c.tbl === 'profit_transactions')?.there === 40, JSON.stringify(counts));

const named = sample.map((r) => ({ ...r, name: r.side === 'here' ? `كابيتال ${r.uid}` : null }));
const sentence = differingRowsSummary(named, counts);
check('the sentence carries the counts', sentence.includes('65'));
check('the sentence carries a name where there is one', sentence.includes('كابيتال a0'));
check('an unnamed row still reads as something', sentence.includes('profit_transactions'));
check('a clean pass says so, it is not silent', differingRowsSummary([], []) === 'مفيش صفوف مختلفة بين الجهازين.');

console.log(`\n${pass}/${pass + fail} passed`);
// Exit explicitly: the harness leaves a database handle and a fake client open, and on Windows an open handle keeps
// the process alive — which hangs `scripts/run-smoke.mjs` for ever instead of reporting a red suite.
process.exit(fail ? 1 : 0);
