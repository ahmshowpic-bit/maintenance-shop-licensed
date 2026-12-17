// Run: npx tsx tests/sync_listener_apply_smoke.ts — the pushed feed and the drain apply the same change once.
// The listener cannot be exercised here (it speaks WebChannel; the proofs use a REST fake), so what IS proven is
// the half that matters: documents the listener hands over go through applyDocuments exactly like the REST drain,
// applied-markers make a change arriving by both paths land once, and pruning keeps a long-lived shop in plan.
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol_harness';
import { firestoreExchange, applyDocuments, applyRemote } from '../backend/src/core/sync/firestore';
import { localBootstrap } from '../backend/src/core/sync/protocol';
import { ensureInstance } from '../backend/src/core/sync/instance';
import { pruneQueue } from '../backend/src/core/sync/prune';
import type { ChangeDocument } from '../backend/src/core/sync/firestoreClient';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pairAndBootstrap(pc, phone);
await pc.db.run("INSERT INTO categories (name) VALUES ('قسم من الكومبيوتر')");
await firestoreExchange(pc.db, pc.ctx);

// what the listener would hand over: the same documents the queue holds, in order
const docs: ChangeDocument[] = [...fake.docs.entries()]
  .filter(([, d]) => d.fields.device?.stringValue === 'pc' && d.fields.tbl?.stringValue === 'categories')
  .map(([, d]) => {
    const f = d.fields;
    const str = (k: string) => f[k]?.stringValue ?? '';
    const num = (k: string) => Number(f[k]?.integerValue ?? 0);
    return {
      id: d.name.split('/').pop() ?? '', protocol: num('protocol'), generation: num('generation'),
      authorUid: str('authorUid'), instance: str('instance'), seq: num('seq'),
      device: 'pc', tbl: str('tbl'), rowId: num('rowId'), op: str('op'), at: str('at'),
      row: f.row?.stringValue ?? null, uid: f.uid?.stringValue || null, agreed: f.agreed?.booleanValue === true,
      parents: f.parents?.stringValue || '[]', base: f.base?.stringValue || '', changed: f.changed?.stringValue || '[]',
      tombstone: f.tombstone?.booleanValue === true,
      acceptedAt: f.acceptedAt?.timestampValue ?? f.acceptedAt?.stringValue ?? d.createTime,
    };
  });
check('the queue holds the computer category document', docs.length === 1, `docs=${docs.length}`);
const fed = await applyDocuments(phone.db, 'pc', docs);
check("the feed's documents land through the same merge",
  (fed.result.inserted.categories ?? 0) === 1
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم من الكومبيوتر'")) === 1);

// the same documents again, this time by the drain the run-on-open path uses
const generation = (await localBootstrap(phone.db)).generation;
const drain = await applyRemote(phone.db, phone.ctx, 'pc', await ensureInstance(pc.db), generation, pc.uid);
check('the same change arriving by the drain applies nothing new',
  (drain.applied?.inserted.categories ?? 0) === 0, JSON.stringify({ read: drain.read }));
check('and the row is still there exactly once',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم من الكومبيوتر'")) === 1);

// the feed delivering a document twice (a reconnect replays it) changes nothing either: applied-marker, same tx
const again = await applyDocuments(phone.db, 'pc', docs);
check('a replayed document from a reconnect applies nothing new',
  (again.result.inserted.categories ?? 0) === 0
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم من الكومبيوتر'")) === 1,
  JSON.stringify(again.result.inserted));

// a feed that dies mid-session: the next open still syncs, because the run-on-open path is untouched
await pc.db.run("INSERT INTO categories (name) VALUES ('قسم بعد ما الفيد وقف')");
await firestoreExchange(pc.db, pc.ctx);
const afterDeath = await firestoreExchange(phone.db, phone.ctx);
check('after the feed died, the run-on-open path still brings the change',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم بعد ما الفيد وقف'")) === 1,
  JSON.stringify({ read: afterDeath.read }));

// ---- pruning: history he will never read does not accumulate
const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
await phone.db.run("INSERT INTO change_log (tbl, row_id, op, at, sent_at) VALUES ('categories', 1, 'update', ?, ?)", old, old);
await phone.db.run("INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, remote_row, resolved_at) VALUES ('items', 999001, 0, 'rejected', '{}', ?)", old);
await phone.db.run("INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, remote_row) VALUES ('items', 999002, 0, 'rejected', '{}')");
await phone.db.run("INSERT INTO sync_report (tbl, remote_id, detail, at, seen_at) VALUES ('stock_movements', 999001, 'قديم', ?, ?)", old, old);
await phone.db.run("INSERT INTO sync_report (tbl, remote_id, detail) VALUES ('stock_movements', 999002, 'لسه ما اتشافش')");
await phone.db.run("INSERT INTO sync_agreed (tbl, local_id, rejected, at) VALUES ('items', 999003, NULL, ?)", old);
const counts = await pruneQueue(phone.db, { days: 30 });
check('a delivered journal entry older than the window is dropped', counts.journal >= 1, JSON.stringify(counts));
check('an answered problem is dropped, an open one is kept',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM sync_conflict WHERE remote_id = 999001')) === 0
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM sync_conflict WHERE remote_id = 999002')) === 1);
check('a seen report is dropped, an unseen one is kept',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM sync_report WHERE remote_id = 999001')) === 0
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM sync_report WHERE remote_id = 999002')) === 1);
check('an agreement for a row that no longer exists is dropped',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM sync_agreed WHERE tbl = 'items' AND local_id = 999003")) === 0);
check('nothing open was touched',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL')) >= 1);

await fake.close();
done();
