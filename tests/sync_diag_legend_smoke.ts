/**
 * The export explains itself: a reader with no context can tell what the file is and what every name and number means.
 *
 * He asked for it in his words — make the log explain the app, so next time it fails he can hand it to someone who was
 * not there. The risk it guards against is the other way round: a legend written from memory that names a step the
 * recorder never emits, or a number the file prints that has no line. So this reads the legend back against the
 * recorder's own vocabulary and against a real export line, and fails if either side has something the other lacks.
 *
 * Run from the repo root: npx tsx tests/sync_diag_legend_smoke.ts
 */
import { DIAG_COUNTER_LEGEND, DIAG_FACTS_LEGEND, DIAG_GATE_LEGEND, diagHeaderText, diagLegendText } from '../backend/src/core/sync/diagnostics';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = ''): void => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

// ---------------------------------------------------------------- the header says what the file is
const header = diagHeaderText({ app: 'Fix Manager', version: '0.5.299', role: 'الكمبيوتر', instance: 'a1b2c3d4e5f6', system: 'win32 v22', takenAt: '2026-12-31T19:31:00.000Z' });
for (const [name, value] of [['the build', '0.5.299'], ['which side produced it', 'الكمبيوتر'], ['the sync instance', 'a1b2c3d4e5f6'], ['the platform', 'win32 v22'], ['when it was taken', '2026-12-31T19:31:00.000Z']] as const) {
  check(`the header names ${name}`, header.includes(value), value);
}
check('the header opens with a line that identifies the report', header.split('\n')[0].includes('تقرير تشخيص المزامنة'));

// ---------------------------------------------------------------- the legend covers the recorder's vocabulary
const legend = diagLegendText();
const lines = legend.split('\n').filter((l) => l.trim().startsWith('•'));
const named = lines.map((l) => l.replace(/^\s*•\s*/, '').split(' — ')[0].trim());
for (const [gate] of DIAG_GATE_LEGEND) check(`every step name has a line: ${gate}`, named.includes(gate));
for (const [counter] of DIAG_COUNTER_LEGEND) check(`every number has a line: ${counter}`, named.includes(counter));
for (const [fact] of DIAG_FACTS_LEGEND) check(`every fact in the data section has a line: ${fact}`, named.includes(fact));
const known = (n: string): boolean => DIAG_GATE_LEGEND.some(([g]) => g === n) || DIAG_COUNTER_LEGEND.some(([c]) => c === n) || DIAG_FACTS_LEGEND.some(([f]) => f === n);
check('no line describes something that is not in the vocabulary', named.every(known), named.filter((n) => !known(n)).join(','));

// ---------------------------------------------------------------- a real export line is fully explained
// The first line of his own file, from 2026-12-31 19:31.
const realLine = '2026-12-31T19:25:36.692Z | exchange | failed | 5111ms | sent=0 recv=0 | boot=bootstrapping/waiting-phone-changes | shop=? session=?';
const tokens = ['gate', 'outcome', 'ms', 'sent', 'recv', 'boot', 'shop', 'session'];
for (const t of tokens) check(`the line's "${t}" has a legend line`, named.includes(t));
const gateInLine = realLine.split('|')[1].trim();
check('the step name in the line has a legend line', named.includes(gateInLine), gateInLine);
check('the legend explains the queue words he will meet in the data', /الطابور/.test(legend) && /held|المعلّق/.test(legend) && /bucket/.test(legend));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
