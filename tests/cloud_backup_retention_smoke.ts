// Run: npx tsx tests/cloud_backup_retention_smoke.ts — one backup on Drive, replaced every day.
// His instruction: a daily copy that replaces the previous one, so Drive never accumulates a history he did not ask for.
// What must never happen is losing the only good copy, so the file just uploaded and verified is never a candidate.
import { filesToDelete, KEEP_PC, pcFiles, type CloudFile } from '../backend/src/modules/settings/cloudBackup.service';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const stamp = (createdTime: string): string => { const d = new Date(createdTime); const p = (n: number): string => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}-${p(d.getUTCMinutes())}-${p(d.getUTCSeconds())}`; };
const f = (id: string, createdTime: string, platform = 'pc', name?: string): CloudFile =>
  ({ id, name: name ?? `pc-backup-${stamp(createdTime)}.msbak`, createdTime, size: 1, appProperties: { app: 'fixmanager', platform } });
const now = new Date('2026-12-16T00:00:00.000Z');

check('exactly one copy is kept', KEEP_PC === 1, String(KEEP_PC));

const three = [f('new', '2026-12-16T00:00:00.000Z'), f('old1', '2026-12-15T00:00:00.000Z'), f('old2', '2026-12-14T00:00:00.000Z')];
const doomed = filesToDelete(three, now, new Set(), 'new');
check('every older computer copy is deleted, the new one stays', doomed.map((x) => x.id).sort().join(',') === 'old1,old2', doomed.map((x) => x.id).join(','));
check('and the new one is still counted as kept', pcFiles(three).filter((x) => !doomed.some((d) => d.id === x.id)).length === 1);

// a Drive clock that says an older file is newer must not cost the fresh copy
const skewed = [f('fresh', '2026-12-10T00:00:00.000Z'), f('yesterday', '2026-12-16T00:00:00.000Z')];
const skewDoomed = filesToDelete(skewed, now, new Set(), 'fresh');
check('a skewed timestamp never deletes the copy just uploaded', !skewDoomed.some((x) => x.id === 'fresh'), skewDoomed.map((x) => x.id).join(',') || 'none');

// a phone backup on the same Drive is never touched by this program
const mixed = [f('pcnew', '2026-12-16T00:00:00.000Z'), f('ph1', '2026-12-15T00:00:00.000Z', 'android', 'android-backup-2026-12-15T00-00-00.msbak')];
const mixedDoomed = filesToDelete(mixed, now, new Set(), 'pcnew');
check('the phone copy is never deleted from the computer', mixedDoomed.length === 0, mixedDoomed.map((x) => x.id).join(',') || 'none');

// a file that failed its upload check is neither kept nor deleted
const withBad = [f('good', '2026-12-16T00:00:00.000Z'), f('bad', '2026-12-15T00:00:00.000Z')];
const badDoomed = filesToDelete(withBad, now, new Set(['bad']), 'good');
check('a file that failed its check is left alone, not counted and not deleted', badDoomed.length === 0, badDoomed.map((x) => x.id).join(',') || 'none');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
