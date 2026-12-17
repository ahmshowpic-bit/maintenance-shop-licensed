// Run: npx tsx tests/firestore_config_smoke.ts — the Firebase config is injected, never committed.
// The Android repository is public, so a project id in the code is a project id published. This proves the loader reads an
// injected config and that the config itself is nowhere in the tracked files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadFirestoreConfig, CONFIG_FILE } from '../backend/src/core/sync/firestoreConfig';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

// a stand-in config with values that are obviously not the real project's
const FAKE = { projectId: 'demo-project-123', apiKey: 'demo-key-123', authDomain: 'demo.example.test', appId: '1:1:web:1' };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbconfig-'));
const file = path.join(dir, CONFIG_FILE);
fs.writeFileSync(file, JSON.stringify(FAKE));

check('no config anywhere means the transport is simply not configured', loadFirestoreConfig({}, () => { const e = new Error('nope') as NodeJS.ErrnoException; e.code = 'ENOENT'; throw e; }) === null);
const fromFile = loadFirestoreConfig({ FM_FIREBASE_CONFIG_FILE: file });
check('the injected file is read', fromFile?.projectId === FAKE.projectId && fromFile?.apiKey === FAKE.apiKey, JSON.stringify(fromFile?.projectId));
const fromEnv = loadFirestoreConfig({ FM_FIREBASE_CONFIG: JSON.stringify(FAKE) });
check('an injected environment value is read too, and wins', fromEnv?.projectId === FAKE.projectId, JSON.stringify(fromEnv?.projectId));
let broken = '';
try { loadFirestoreConfig({ FM_FIREBASE_CONFIG: '{"projectId":"x"}' }); } catch (e) { broken = String((e as Error).message); }
check('a config without a key fails loudly instead of half-working', broken.includes('missing projectId or apiKey'), broken);
let junk = '';
try { loadFirestoreConfig({ FM_FIREBASE_CONFIG: 'not json' }); } catch (e) { junk = String((e as Error).message); }
check('a config that is not JSON fails loudly', junk.includes('not valid JSON'), junk);

// and the config is not in the tracked files: no api key, no app id, no firebase host, and — when the real config is
// injected for this run — not the real project id either
const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8' }).trim();
const branches = (): string[] => {
  try {
    return git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n')
      .filter((b) => ['sync-only', 'sync', 'onboarding', 'firebase-sync'].includes(b));
  } catch { return []; }   // a copied tree without .git: the working-tree scan below covers it
};
const real = loadFirestoreConfig();
const patterns = ['AIza[0-9A-Za-z_-]{10,}', 'firebasestorage\\.app', '[0-9]{12}:web:', '\\.firebaseapp\\.com'];
if (real?.projectId) patterns.push(real.projectId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const hits: string[] = [];
for (const p of patterns) {
  for (const branch of branches()) {
    try {
      const out = git('grep', '-I', '-l', '-E', p, branch, '--', '.', ':!*.lock', ':!package-lock.json');
      if (out) hits.push(`${branch}: ${out.split('\n').slice(0, 3).join(' ')}`);
    } catch { /* no match in that branch */ }
  }
}
// no git (or no matching branch): scan the working tree itself, excluding dependencies and lockfiles
if (!branches().length) {
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true })
    .flatMap((e) => e.name === 'node_modules' || e.name === '.git' ? []
      : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
    .filter((f) => /\.(ts|tsx|js|mjs|json|md|html|sql)$/.test(f) && !f.endsWith('package-lock.json'));
  const regexes = patterns.map((p) => new RegExp(p));
  for (const f of walk(process.cwd())) {
    if (f.endsWith('tests/firestore_config_smoke.ts')) continue;   // the patterns themselves live here
    const text = fs.readFileSync(f, 'utf8');
    if (regexes.some((r) => r.test(text))) hits.push(path.relative(process.cwd(), f));
  }
}
check(`no api key, app id or firebase host in the tracked files${real?.projectId ? ' (the real project id checked too)' : ' (no real config in this run: shapes only)'}`, hits.length === 0, hits.join(' | ') || 'none');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
