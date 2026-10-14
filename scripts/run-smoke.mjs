// Runs every tests/*_smoke.ts. A section adds tests/<section>_smoke.ts and never edits package.json.
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const files = readdirSync('tests').filter((f) => f.endsWith('_smoke.ts')).sort();
let failed = 0;
for (const f of files) {
  console.log(`\n== ${f}`);
  const r = spawnSync('npx', ['tsx', `tests/${f}`], { stdio: 'inherit', shell: true });
  if (r.status !== 0) failed++;
}
process.exit(failed ? 1 : 0);
