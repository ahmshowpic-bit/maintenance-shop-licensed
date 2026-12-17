// Run: npx tsx tests/firestore_cursor_smoke.ts (from the repo root)
//
// A runQuery cursor is a full document name, and Firestore parses it strictly: `projects/_` was read as project «_» with an
// empty database id and the whole read was refused («Invalid project ID(_) or database ID()»), so every drain failed and
// nothing was ever delivered. The stand-in accepted the wildcard, so no proof noticed.
import { createFirestoreClient, changeName } from '../backend/src/core/sync/firestoreClient';
import { fakeFirestore } from './firestore_fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const seen: Array<{ body: unknown }> = [];
const fetchImpl = async (_url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
  seen.push({ body: init?.body ? JSON.parse(init.body) as unknown : null });
  return { ok: true, status: 200, text: async () => '[]' };
};
const client = createFirestoreClient({ projectId: 'demo-project', apiKey: 'k' }, { fetchImpl });
client.useToken('token', 'shop-uid');

await client.changes('android', 'inst-7', 41);
const cursor = ((seen.at(-1)?.body as { structuredQuery?: { startAt?: { values?: Array<{ referenceValue?: string }> } } }).structuredQuery?.startAt?.values?.[0]?.referenceValue) ?? '';
check('the cursor names the configured project, not the wildcard', cursor.startsWith('projects/demo-project/databases/(default)/documents/'), cursor);
check('`projects/_` is gone', !cursor.includes('projects/_'));
check('it points at the next sequence number in this shop', cursor === `projects/demo-project/databases/(default)/documents/shops/shop-uid/changes/${changeName('android', 'inst-7', 42)}`, cursor);

await client.changes('android', 'inst-7', null);
const first = ((seen.at(-1)?.body as { structuredQuery?: { startAt?: { values?: Array<{ referenceValue?: string }> } } }).structuredQuery?.startAt?.values?.[0]?.referenceValue) ?? '';
check('with no position yet the cursor is sequence 1', first.endsWith(changeName('android', 'inst-7', 1)), first);

// Protocol 2: a journal is always named by (device, instance) — the control record names the ONE authorised
// instance, and applyRemote reads nothing when there is none. The query therefore filters on both, exactly.
const filters = JSON.stringify((seen.at(-1)?.body as { structuredQuery?: { where?: unknown } }).structuredQuery?.where ?? {});
check('the query filters on exactly the authorised device and journal instance',
  filters.includes('"android"') && filters.includes('"inst-7"'), filters);

const fake = await fakeFirestore();
const refused = await fetch(`${fake.url}/projects/demo-project/databases/(default)/documents/shops/shop-uid:runQuery`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
  body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'changes' }], startAt: { values: [{ referenceValue: 'projects/_/databases/(default)/documents/shops/shop-uid/changes/x' }] } } }),
});
const text = await refused.text();
check('the stand-in refuses `projects/_` the way the service did', refused.status === 400 && text.includes('Invalid project ID(_)'), `${refused.status} ${text.slice(0, 100)}`);
await fake.close();

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
