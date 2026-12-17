// Runs every tests/*_smoke.ts. A section adds tests/<section>_smoke.ts and never edits package.json.
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const files = readdirSync('tests').filter((f) => f.endsWith('_smoke.ts')).sort();
const red = [];
for (const f of files) {
  console.log(`\n== ${f}`);
  const r = spawnSync('npx', ['tsx', `tests/${f}`], { stdio: 'inherit', shell: true });
  // A suite that CRASHES prints a stack and no FAIL line, so counting only the FAIL lines said «all green» over a red run.
  // Every suite that exits non-zero is named here, with its code, and the summary repeats the list at the end.
  if (r.status !== 0) red.push(`${f} (exit ${r.status})`);
}
for (const f of red) console.log(`RED ${f}`);
console.log(`\n${files.length - red.length} of ${files.length} smoke suites green${red.length ? `, ${red.length} red` : ''}`);
process.exit(red.length ? 1 : 0);
