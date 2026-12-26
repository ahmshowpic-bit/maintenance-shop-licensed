import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { pruneQueue, PRUNE_MAX_ELAPSED_MS } from '../backend/src/core/sync/protocol';
import { changeName, createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { fakeFirestore } from './firestore_fake';
import { checker, makeWorld, claim, pairAndBootstrap, SHOP } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';

const { check, done } = checker();
const control = { protocol: 2, generation: 1, pcUid: 'pc-uid', pcInstance: 'pc-inst', phoneUid: 'phone-uid', phoneInstance: 'phone-inst', phoneState: 'verified' as const, pairingCodeHash: '', pairingExpiresAt: '', recoveryHash: '', updatedAt: '' };
const docName = (collection: string, id: string): string => `shops/${SHOP}/${collection}/${id}`;
const field = (value: string | number | boolean) => typeof value === 'number'
  ? { integerValue: String(value) } : typeof value === 'boolean' ? { booleanValue: value } : { stringValue: value };
const putDoc = (fake: Awaited<ReturnType<typeof fakeFirestore>>, collection: string, id: string, fields: Record<string, string | number | boolean>): void => {
  const pathName = docName(collection, id);
  const at = new Date().toISOString();
  fake.docs.set(pathName, {
    name: `projects/demo-shop/databases/(default)/documents/${pathName}`,
    fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, field(value)])),
    createTime: at, updateTime: at,
  });
};
const putAck = (fake: Awaited<ReturnType<typeof fakeFirestore>>, device: 'pc' | 'android', throughSeq: number): void => {
  putDoc(fake, 'acks', device, { device, generation: 1, throughSeq, rows: '[]' });
};
const putChange = (fake: Awaited<ReturnType<typeof fakeFirestore>>, device: 'pc' | 'android', instance: string, seq: number): void => {
  const pathName = docName('changes', changeName(device, instance, seq));
  const at = new Date().toISOString();
  fake.docs.set(pathName, {
    name: `projects/demo-shop/databases/(default)/documents/${pathName}`,
    fields: { device: field(device), instance: field(instance), seq: field(seq), generation: field(1) },
    createTime: at, updateTime: at,
  });
};
const fixture = (label: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sync-prune-${label}-`));
  const opened = openDatabase({ path: path.join(dir, 'shop.db'), key: crypto.randomBytes(32) });
  migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: opened.capabilities });
  const db = new NodeADb(opened.db);
  return { dir, opened, db, close: () => { opened.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
};
const setting = async (db: NodeADb, key: string, value: string): Promise<void> => {
  await db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
};
const delay = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  const onAbort = (): void => { clearTimeout(timer); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
});
const clientFor = (fake: Awaited<ReturnType<typeof fakeFirestore>>, fetchImpl?: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>) => {
  const client = createFirestoreClient({ projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url }, fetchImpl ? { fetchImpl } : {});
  client.setShopId(SHOP);
  client.useToken('pc-uid', 'pc-uid');
  return client;
};

// One delayed network round trip must remove the same first 200 acknowledged docs,
// leave the 201st and the other journal untouched, and never alter local waiting rows.
{
  const fake = await fakeFirestore();
  const f = fixture('batch');
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const commitSizes: number[] = [];
  let delayedRequests = 0;
  const client = clientFor(fake, async (url, init) => {
    if (url.endsWith(':commit') && init?.method === 'POST') {
      const writes = (JSON.parse(init.body ?? '{}') as { writes?: Array<{ delete?: string }> }).writes ?? [];
      if (writes.length && writes.every((write) => typeof write.delete === 'string')) commitSizes.push(writes.length);
    }
    delayedRequests++;
    await delay(150, init?.signal);
    return nativeFetch(url, init);
  });
  putAck(fake, 'android', 201);
  putAck(fake, 'pc', 2);
  for (let seq = 1; seq <= 201; seq++) putChange(fake, 'pc', 'pc-inst', seq);
  putChange(fake, 'android', 'phone-inst', 1);
  putChange(fake, 'android', 'phone-inst', 2);
  await setting(f.db, 'sync_bootstrap_swept:1', new Date().toISOString());
  await f.db.run('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)',
    'capital_transactions', 9001, 'ref_id', 'android', JSON.stringify({ amount: 123, kind: 'deposit', created_at: '2026-12-20T10:00:00.000Z' }));
  const waitingBefore = await f.db.all<{ tbl: string; remote_id: number; row: string }>('SELECT tbl, remote_id, row FROM sync_waiting ORDER BY id');
  const started = Date.now();
  const deleted = await pruneQueue(f.db, client, control);
  const elapsed = Date.now() - started;
  const waitingAfter = await f.db.all<{ tbl: string; remote_id: number; row: string }>('SELECT tbl, remote_id, row FROM sync_waiting ORDER BY id');
  const remainingPc = [...fake.docs.entries()].filter(([name, doc]) => name.startsWith(`shops/${SHOP}/changes/`) && doc.fields.device?.stringValue === 'pc').map(([, doc]) => Number(doc.fields.seq?.integerValue)).sort((a, b) => a - b);
  check('200 acknowledged journal docs use one delayed commit and finish near one round trip',
    deleted === 200 && commitSizes.length === 1 && commitSizes[0] === 200 && delayedRequests === 4 && elapsed < 1000,
    JSON.stringify({ deleted, commits: commitSizes, delayedRequests, elapsed }));
  check('the page cap leaves later and other-journal documents untouched',
    JSON.stringify(remainingPc) === JSON.stringify([201])
    && fake.docs.has(docName('changes', changeName('android', 'phone-inst', 1)))
    && fake.docs.has(docName('changes', changeName('android', 'phone-inst', 2))));
  check('pruning leaves local sync_waiting rows byte-for-byte unchanged', JSON.stringify(waitingAfter) === JSON.stringify(waitingBefore));
  await fake.close();
  f.close();
}

// The same 200-name ceiling covers journal and bootstrap-generation deletes. A partial
// manifest sweep resumes from a local cursor and later removes the remaining same targets.
{
  const fake = await fakeFirestore();
  const f = fixture('shared-cap');
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const commitSizes: number[] = [];
  const client = clientFor(fake, async (url, init) => {
    if (url.endsWith(':commit') && init?.method === 'POST') {
      const writes = (JSON.parse(init.body ?? '{}') as { writes?: Array<{ delete?: string }> }).writes ?? [];
      if (writes.length && writes.every((write) => typeof write.delete === 'string')) commitSizes.push(writes.length);
    }
    return nativeFetch(url, init);
  });
  putAck(fake, 'android', 199);
  putAck(fake, 'pc', 0);
  for (let seq = 1; seq <= 199; seq++) putChange(fake, 'pc', 'pc-inst', seq);
  const chunks = [
    { id: 'chunk-1', digest: 'a', rows: 1, sections: ['home'], encoding: 'json' },
    { id: 'chunk-2', digest: 'b', rows: 1, sections: ['inventory'], encoding: 'json' },
  ];
  putDoc(fake, 'bootstrap', '1', { generation: 1, cutoffSeq: 0, pcInstance: 'pc-inst', phoneInstance: 'phone-inst', ready: true, createdAt: '', chunks: JSON.stringify(chunks), tables: '{}' });
  for (const id of ['chunk-1', 'chunk-2']) putDoc(fake, 'bootstrap/1/chunks', id, { generation: 1 });
  for (const id of ['progress', 'ack', 'retry-request']) putDoc(fake, 'bootstrap/1/meta', id, { generation: 1 });
  const before = await f.db.all<{ tbl: string; remote_id: number; row: string }>('SELECT tbl, remote_id, row FROM sync_waiting ORDER BY id');
  const first = await pruneQueue(f.db, client, control);
  const cursor = await f.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', 'sync_bootstrap_sweep_cursor:1');
  check('journal-first deletes consume the shared cap before bootstrap',
    first === 200 && commitSizes[0] === 200 && cursor?.value === '1'
    && !fake.docs.has(docName('bootstrap/1/chunks', 'chunk-1'))
    && fake.docs.has(docName('bootstrap/1/chunks', 'chunk-2'))
    && fake.docs.has(docName('bootstrap', '1')));

  await setting(f.db, 'sync_prune_last_at', new Date(Date.now() - 600_000).toISOString());
  const second = await pruneQueue(f.db, client, control);
  const sweepDone = await f.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', 'sync_bootstrap_swept:1');
  const waitingAfter = await f.db.all<{ tbl: string; remote_id: number; row: string }>('SELECT tbl, remote_id, row FROM sync_waiting ORDER BY id');
  check('bootstrap sweep resumes and commits remaining chunks plus meta and root',
    second === 5 && commitSizes.length === 2 && commitSizes[1] === 5 && sweepDone?.value !== undefined
    && ![...fake.docs.keys()].some((name) => name.startsWith(`shops/${SHOP}/bootstrap/`)));
  check('bounded sweep did not alter waiting rows', JSON.stringify(waitingAfter) === JSON.stringify(before));
  await fake.close();
  f.close();
}

// Each remote request receives only the time left in the pass; a slow list call
// is aborted at the elapsed cap and cannot start a delete commit afterward.
{
  const fake = await fakeFirestore();
  const f = fixture('elapsed');
  const nativeFetch = globalThis.fetch.bind(globalThis);
  let deleteCommits = 0;
  const client = clientFor(fake, async (url, init) => {
    if (url.endsWith(':runQuery')) await delay(5000, init?.signal);
    if (url.endsWith(':commit') && init?.method === 'POST') deleteCommits++;
    return nativeFetch(url, init);
  });
  putAck(fake, 'android', 1);
  putAck(fake, 'pc', 0);
  putChange(fake, 'pc', 'pc-inst', 1);
  await setting(f.db, 'sync_bootstrap_swept:1', new Date().toISOString());
  const started = Date.now();
  const deleted = await pruneQueue(f.db, client, control);
  const elapsed = Date.now() - started;
  check('slow name lookup is cut off by the elapsed budget without deleting anything',
    deleted === 0 && deleteCommits === 0 && elapsed <= PRUNE_MAX_ELAPSED_MS + 250
    && fake.docs.has(docName('changes', changeName('pc', 'pc-inst', 1))),
    JSON.stringify({ deleted, deleteCommits, elapsed }));
  await fake.close();
  f.close();
}

// A delayed maintenance lookup must not extend the caller-facing exchange promise.
{
  const { fake, pc, phone } = await makeWorld();
  await claim(pc);
  await pairAndBootstrap(pc, phone);
  const client = createFirestoreClient({ projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url });
  client.setShopId(SHOP);
  client.useToken(pc.uid, pc.uid);
  const existing = await client.getDoc('control/state');
  const pcInstance = String(existing?.fields.pcInstance ?? '');
  await new Promise((resolve) => setTimeout(resolve, 150)); // let the earlier detached pass finish before seeding its next page
  const watermarkKey = `sync_pruned_through:pc:${pcInstance}`;
  const watermark = Number((await pc.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', watermarkKey))?.value ?? 0);
  const nextSeq = watermark + 1;
  putAck(fake, 'android', nextSeq);
  putChange(fake, 'pc', pcInstance, nextSeq);
  await pc.db.run("DELETE FROM settings WHERE key = 'sync_prune_last_at'");
  let pruneLookupStarted = false;
  client.changeNames = async () => { pruneLookupStarted = true; return new Promise<string[]>(() => undefined); };
  const started = Date.now();
  const result = await firestoreExchange(pc.db, { ...pc.ctx, client });
  const elapsed = Date.now() - started;
  await new Promise((resolve) => setTimeout(resolve, 250));
  const backgroundMarker = (await pc.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', 'sync_prune_last_at'))?.value ?? 'missing';
  check('firestoreExchange returns without awaiting PC pruning', elapsed < 1000, `elapsed=${elapsed}ms state=${result.state}`);
  check('the detached prune starts after the exchange', pruneLookupStarted, `phoneState=${String((await client.getDoc('control/state'))?.fields.phoneState)} pruneMarker=${backgroundMarker}`);
  await fake.close();
}

done();
