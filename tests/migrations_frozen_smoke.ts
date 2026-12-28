/**
 * A migration is frozen the moment it ships.
 *
 * 20 Dec 2026: a comment inside `056_sync_uid_peer.sql` was edited to replace live shop figures with synthetic ones. The
 * file was already applied on his computer, so its recorded checksum no longer matched and the program refused to open
 * the database at all: «تعذّر تشغيل قاعدة البيانات أو الخادم المحلي». A wrong figure in a comment costs nothing; an
 * unopenable shop costs him his work.
 *
 * This is the guard: every migration that has ever shipped is pinned by its sha256 in backend/src/migrations/checksums.json,
 * computed the same way the migrator does it (line endings normalised). This proof fails if any pinned file changed by a
 * single byte, or if a migration file exists with no pin — so adding one is a deliberate, visible act, never a silent edit.
 * Run from the repo root: node --import tsx tests/migrations_frozen_smoke.ts
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const dir = path.join(process.cwd(), 'backend/src/migrations');
const pinFile = path.join(dir, 'checksums.json');
const pins = (JSON.parse(fs.readFileSync(pinFile, 'utf8')) as { pinned: Record<string, string> }).pinned;
const files = fs.readdirSync(dir).filter((f) => /^\d{3,}_[a-z0-9_]+\.sql$/.test(f)).sort();
const digest = (f: string): string => createHash('sha256').update(fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n')).digest('hex');

// The schema maximum the program refuses to open a database above. It must be the highest migration that ships, or the
// program applies a migration and then locks itself out of the database it just wrote (0.5.241 on 28 Dec 2026: migration
// 062 shipped with APP_SCHEMA_MAX still at 61, so the first launch applied 062 and the next open refused it as too new).
const settings = fs.readFileSync(path.join(process.cwd(), 'shared/types/settings.ts'), 'utf8');
const declaredMax = Number(/APP_SCHEMA_MAX\s*=\s*(\d+)/.exec(settings)?.[1] ?? 0);
const highest = Math.max(...files.map((f) => Number(/^(\d+)_/.exec(f)![1])));
check('APP_SCHEMA_MAX is the highest migration that ships', declaredMax === highest, `declared ${declaredMax}, highest file ${highest}`);

const changed = files.filter((f) => pins[f] !== undefined && pins[f] !== digest(f));
const unpinned = files.filter((f) => pins[f] === undefined);
const missing = Object.keys(pins).filter((f) => !files.includes(f));

check('no shipped migration has been edited', changed.length === 0, changed.join(', '));
check('every migration file is pinned', unpinned.length === 0, unpinned.join(', '));
check('no pinned migration has been deleted', missing.length === 0, missing.join(', '));
check('the released set is the set that ships', files.length === Object.keys(pins).length, `${files.length} files, ${Object.keys(pins).length} pins`);

// the check must be able to see an edit at all: a one-character change is caught here, not in a customer's shop
const sample = files[0]!;
const original = fs.readFileSync(path.join(dir, sample), 'utf8');
try {
  fs.writeFileSync(path.join(dir, sample), `${original}\n-- an edit that must never happen\n`);
  check('a single added line IS detected', digest(sample) !== pins[sample]);
} finally {
  fs.writeFileSync(path.join(dir, sample), original);
}
check('and the file is back to its released bytes', digest(sample) === pins[sample]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
