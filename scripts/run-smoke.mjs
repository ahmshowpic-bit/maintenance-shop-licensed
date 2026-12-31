// Runs every tests/*_smoke.ts. A section adds tests/<section>_smoke.ts and never edits package.json.
//
// A red suite used to leave the run green, because the workflow wrapped this in `continue-on-error`. It printed
// «106 of 151 green, 45 red» and the build shipped anyway — so a sync suite could break and nothing stopped it, which is
// exactly what happened on the night of 2026-12-31. Now a red suite FAILS this script, and the only suites allowed to be
// red are the ones named in tests/expected-red.txt, each with a one-line reason. A suite that goes green there must come
// off the list; a suite that goes red without being on the list stops the build.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const files = readdirSync('tests').filter((f) => f.endsWith('_smoke.ts')).sort();
const expected = new Map();
if (existsSync('tests/expected-red.txt')) {
  for (const line of readFileSync('tests/expected-red.txt', 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const [suite, ...rest] = t.split('\t');
    expected.set(suite.trim(), rest.join(' ').trim() || 'no reason written');
  }
}
const red = [];
for (const f of files) {
  console.log(`\n== ${f}`);
  const r = spawnSync('npx', ['tsx', `tests/${f}`], { stdio: 'inherit', shell: true });
  // A suite that CRASHES prints a stack and no FAIL line, so counting only the FAIL lines said «all green» over a red run.
  if (r.status !== 0) red.push(f);
}
const unexpected = red.filter((f) => !expected.has(f));
const tolerated = red.filter((f) => expected.has(f));
const stale = [...expected.keys()].filter((f) => files.includes(f) && !red.includes(f));
for (const f of tolerated) console.log(`EXPECTED-RED ${f} — ${expected.get(f)}`);
for (const f of stale) console.log(`STALE ENTRY ${f} — listed in tests/expected-red.txt but green; take it off the list`);
for (const f of unexpected) console.log(`RED ${f}`);
console.log(`\n${files.length - red.length} of ${files.length} smoke suites green, ${red.length} red (${tolerated.length} expected, ${unexpected.length} unexpected)`);
// A stale entry is not a build failure: the list is bookkeeping and a green suite is never a reason to stop shipping.
process.exit(unexpected.length ? 1 : 0);
