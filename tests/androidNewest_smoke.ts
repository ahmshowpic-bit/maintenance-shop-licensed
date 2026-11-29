// Run: npx tsx tests/androidNewest_smoke.ts: which Android backup is flagged "newest" (pure function, no Drive).
import assert from 'node:assert/strict';
import { markNewest } from '../backend/src/modules/settings/cloudBackup.service';

const row = (id: string, createdAt: string, driveTime = createdAt, name = `android-backup-${id}.msbak`) =>
  ({ id, name, createdAt, bytes: 1, schemaVersion: 18, driveTime });

// the order of the input never decides: the real time does
let r = markNewest([row('a', '2026-11-01T10:00:00Z'), row('c', '2026-11-03T10:00:00Z'), row('b', '2026-11-02T10:00:00Z')]);
assert.deepEqual(r.map((x) => x.id), ['c', 'b', 'a']); assert.deepEqual(r.map((x) => x.newest), [true, false, false]);
// a later UPLOAD of an older backup does not win: the phone's own time is used
r = markNewest([row('old', '2026-11-01T10:00:00Z', '2026-11-05T10:00:00Z'), row('new', '2026-11-04T10:00:00Z', '2026-11-04T10:01:00Z')]);
assert.equal(r.find((x) => x.newest)!.id, 'new');
// equal times: Drive's time breaks the tie, then the name; still exactly one flagged
r = markNewest([row('x', '2026-11-04T10:00:00Z', '2026-11-04T10:05:00Z'), row('y', '2026-11-04T10:00:00Z', '2026-11-04T10:06:00Z')]);
assert.equal(r.filter((x) => x.newest).length, 1); assert.equal(r[0]!.id, 'y');
r = markNewest([row('p', '2026-11-04T10:00:00Z', '2026-11-04T10:00:00Z', 'android-backup-2026-11-04T10-00-00.msbak'), row('q', '2026-11-04T10:00:00Z', '2026-11-04T10:00:00Z', 'android-backup-2026-11-04T10-00-01.msbak')]);
assert.equal(r[0]!.id, 'q'); assert.equal(r.filter((x) => x.newest).length, 1);
// an unreadable time sorts last and is never flagged; if none is readable nothing is flagged
r = markNewest([row('bad', 'not-a-date', 'not-a-date'), row('good', '2026-11-01T00:00:00Z')]);
assert.deepEqual(r.map((x) => [x.id, x.newest]), [['good', true], ['bad', false]]);
r = markNewest([row('bad1', '', ''), row('bad2', 'x', 'y')]); assert.equal(r.filter((x) => x.newest).length, 0);
assert.deepEqual(markNewest([]), []);
console.log('androidNewest_smoke OK');
