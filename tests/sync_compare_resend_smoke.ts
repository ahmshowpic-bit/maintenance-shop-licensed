import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createCompareSession, openCompareSession, publishCompareResponse, readCompareSession, reJournalOwnedRows, type CompareLists, type CompareTuple } from '../backend/src/core/sync/compareResend';
import type { ADb } from '../backend/src/core/database/adb';
import type { DeviceRole } from '../backend/src/core/sync/protocol';
import type { FirestoreClient, FsDoc } from '../backend/src/core/sync/firestoreClient';
import { reportFilteredChanges } from '../backend/src/core/sync/filterReports';
import type { ChangeDocument } from '../backend/src/core/sync/firestoreClient';
import { createHash } from 'node:crypto';

const tables = ['capital_transactions', 'profit_transactions', 'repair_payments', 'stock_movements'] as const;
type T = typeof tables[number];
const headers: Record<T, string> = {
  capital_transactions: 'capital_transactions (amount | kind | created_at):',
  profit_transactions: 'profit_transactions (amount | kind | created_at):',
  repair_payments: 'repair_payments (repair uid | amount | paid_at | deleted_at):',
  stock_movements: 'stock_movements (item uid | change_qty | reason | created_at):',
};
const jsonValue = (s: string): unknown => { try { return JSON.parse(s); } catch { return s; } };
function rowsFromExport(text: string, tbl: T): Array<{ tuple: Record<string, string | number | null>; rowUid: string }> {
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf(headers[tbl]);
  if (start < 0) throw new Error(`missing diagnostics section for ${tbl}`);
  const output: Array<{ tuple: Record<string, string | number | null>; rowUid: string }> = [];
  for (let i = start + 1; i < lines.length; i++) {
    const rawLine = lines[i]!;
    if (!rawLine.startsWith('  ')) break;
    const line = rawLine.trim();
    const parts = line.split(' | ');
    let tuple: Record<string, string | number | null>;
    if (tbl === 'capital_transactions' || tbl === 'profit_transactions') {
      if (parts.length !== 3) continue;
      tuple = { amount: Number(parts[0]), kind: String(jsonValue(parts[1])), created_at: String(jsonValue(parts[2])) };
    } else if (tbl === 'repair_payments') {
      if (parts.length !== 4) continue;
      tuple = { repairUid: jsonValue(parts[0]) as string | null, amount: Number(parts[1]), paid_at: String(jsonValue(parts[2])), deleted_at: jsonValue(parts[3]) as string | null };
    } else {
      if (parts.length !== 4) continue;
      tuple = { itemUid: jsonValue(parts[0]) as string | null, change_qty: Number(parts[1]), reason: String(jsonValue(parts[2])), created_at: String(jsonValue(parts[3])) };
    }
    // These exports omit row UIDs, so the fixture assigns a deterministic UID to each exact identity tuple.
    // The production path uses sync_uid, never this derived test identity.
    const stableIdentity = JSON.stringify(tuple);
    output.push({ tuple, rowUid: createHash('sha256').update(`${tbl}|${stableIdentity}`).digest('hex').slice(0, 32) });
  }
  // Preserve repeated identical tuples as repeated rows while keeping their ordering stable between exports.
  const seen = new Map<string, number>();
  for (const row of output) {
    const n = seen.get(row.rowUid) ?? 0;
    seen.set(row.rowUid, n + 1);
    if (n) row.rowUid = createHash('sha256').update(`${row.rowUid}|duplicate|${n}`).digest('hex').slice(0, 32);
  }
  return output;
}
function syntheticRows(tbl: T): Array<{ tuple: Record<string, string | number | null>; rowUid: string }> {
  const tuples: Record<T, Record<string, string | number | null>> = {
    capital_transactions: { amount: 100, kind: 'repair_collection', created_at: '2026-01-01T00:00:00.000Z' },
    profit_transactions: { amount: 100, kind: 'repair_collection', created_at: '2026-01-01T00:00:00.000Z' },
    repair_payments: { repairUid: 'repair-one', amount: 100, paid_at: '2026-01-01T00:00:00.000Z', deleted_at: null },
    stock_movements: { itemUid: 'item-one', change_qty: 1, reason: 'fixture', created_at: '2026-01-01T00:00:00.000Z' },
  };
  return [{ rowUid: `${tbl}-one`, tuple: tuples[tbl] }];
}
const parseLists = (text: string | null): CompareLists => Object.fromEntries(tables.map((tbl) => [tbl, text ? rowsFromExport(text, tbl) : syntheticRows(tbl)])) as CompareLists;

class FixtureDb {
  txDepth = 0;
  journal: Array<{ tbl: string; rowId: number; op: string; actor: string }> = [];
  reports = new Map<string, string>();
  constructor(readonly role: DeviceRole, readonly uid: string, readonly peerUid: string, readonly instance: string, readonly peerInstance: string, readonly lists: CompareLists) {}
  async exec(_sql: string): Promise<void> {}
  async pragma(_sql: string): Promise<void> {}
  async all<T = unknown>(sql: string, ..._args: unknown[]): Promise<T[]> {
    if (sql.includes('FROM capital_transactions ')) return this.lists.capital_transactions.map((r) => ({ rowUid: r.rowUid, amount: r.tuple.amount, kind: r.tuple.kind, created_at: r.tuple.created_at })) as T[];
    if (sql.includes('FROM profit_transactions ')) return this.lists.profit_transactions.map((r) => ({ rowUid: r.rowUid, amount: r.tuple.amount, kind: r.tuple.kind, created_at: r.tuple.created_at })) as T[];
    if (sql.includes('FROM repair_payments p')) return this.lists.repair_payments.map((r) => ({ rowUid: r.rowUid, repairUid: r.tuple.repairUid, amount: r.tuple.amount, paid_at: r.tuple.paid_at, deleted_at: r.tuple.deleted_at })) as T[];
    if (sql.includes('FROM stock_movements m')) return this.lists.stock_movements.map((r) => ({ rowUid: r.rowUid, itemUid: r.tuple.itemUid, change_qty: r.tuple.change_qty, reason: r.tuple.reason, created_at: r.tuple.created_at })) as T[];
    return [];
  }
  async get<T = unknown>(sql: string, ...args: unknown[]): Promise<T | undefined> {
    if (sql.includes('FROM sync_bootstrap WHERE id = 1')) return {
      state: 'verified', generation: 9, shop_id: 'shop', device_uid: this.uid,
      peer_uid: this.peerUid, peer_instance: this.peerInstance, cutoff_seq: null, manifest_digest: null, detail: null,
    } as T;
    if (sql.includes('AS n') && sql.includes('capital_transactions')) return { n: 0 } as T;
    if (sql.includes('SELECT local_id FROM sync_uid')) {
      const tbl = String(args[0]); const uid = String(args[1]);
      const row = this.lists[tbl as T]?.find((r) => r.rowUid === uid);
      return row ? { local_id: Math.max(1, this.lists[tbl as T].indexOf(row) + 1) } as T : undefined;
    }
    if (sql.includes('SELECT id FROM "')) return { id: Number(args[0]) } as T;
    return undefined;
  }
  async run(sql: string, ...args: unknown[]): Promise<{ changes: number; lastId: number }> {
    if (sql.includes('INSERT INTO change_log')) this.journal.push({ tbl: String(args[0]), rowId: Number(args[1]), op: 'update', actor: 'sync-compare' });
    if (sql.includes('INSERT INTO sync_report')) {
      const key = `${String(args[0])}:${String(args[1])}`;
      const line = String(args[3]);
      const old = this.reports.get(key);
      if (!old) this.reports.set(key, line);
      else if (!old.includes(line)) this.reports.set(key, `${old}\n${line}`);
    }
    return { changes: 1, lastId: this.journal.length };
  }
}

class SharedFirestore {
  docs = new Map<string, FsDoc>();
  control: FsDoc = { id: 'state', fields: {
    protocol: 2, generation: 9, pcUid: 'pc-uid', phoneUid: 'phone-uid', pcInstance: 'pc-instance', phoneInstance: 'phone-instance', phoneState: 'verified',
  }, createTime: '', updateTime: '' };
  client(db: FixtureDb): FirestoreClient {
    const store = this;
    return {
      shopId: () => 'shop', setShopId: () => undefined, useToken: () => undefined, uid: () => db.uid, token: () => 'test',
      publish: async () => ({ acceptedAt: '', alreadyExisted: false }), changes: async () => [], devices: async () => [],
      publishDevice: async () => undefined, deviceInfo: async () => null,
      getDoc: async (path) => path === 'control/state' ? store.control : store.docs.get(path) ?? null,
      patchDoc: async (path, fields) => {
        const doc: FsDoc = { id: path.split('/').pop() ?? '', fields: { ...(store.docs.get(path)?.fields ?? {}), ...fields }, createTime: '', updateTime: '' };
        store.docs.set(path, doc); return doc;
      }, deleteDoc: async () => undefined, deleteDocs: async () => undefined, listDocs: async () => [], changeNames: async () => [],
    } as unknown as FirestoreClient;
  }
}

const phonePath = process.env.FM_PHONE_EXPORT;
const pcPath = process.env.FM_PC_EXPORT;
const phoneText = phonePath ? fs.readFileSync(phonePath, 'utf8') : null;
const pcText = pcPath ? fs.readFileSync(pcPath, 'utf8') : null;
const phoneLists = parseLists(phoneText);
const pcLists = parseLists(pcText);
const phone = new FixtureDb('android', 'phone-uid', 'pc-uid', 'phone-instance', 'pc-instance', phoneLists);
const pc = new FixtureDb('pc', 'pc-uid', 'phone-uid', 'pc-instance', 'phone-instance', pcLists);
const cloud = new SharedFirestore();
const phoneClient = cloud.client(phone);
const pcClient = cloud.client(pc);
const created = await createCompareSession(phone as unknown as ADb, phoneClient, 'android');
const androidCreator = await publishCompareResponse(phone as unknown as ADb, phoneClient, 'android', created.sessionId);
assert.equal(androidCreator.peerReady, false);
assert.deepEqual(androidCreator.own, phoneLists);
const partner = await publishCompareResponse(pc as unknown as ADb, pcClient, 'pc', created.sessionId);
const phoneView = await readCompareSession(phone as unknown as ADb, phoneClient, 'android', created.sessionId);
assert.equal(partner.peerReady, true);
assert.equal(phoneView.peerReady, true);
assert.deepEqual(phoneView.peer, pcLists);
assert.deepEqual(partner.peer, phoneLists);

// ---- both devices open the SAME session without an id: whoever is first creates it, the other joins ----------
const pcOpened = await openCompareSession(pc as unknown as ADb, pcClient, 'pc');
const phoneOpened = await openCompareSession(phone as unknown as ADb, phoneClient, 'android');
assert.equal(phoneOpened.sessionId, pcOpened.sessionId, 'the phone joined the session the computer opened');
assert.equal(pcOpened.peerReady, false);
assert.equal(phoneOpened.peerReady, true, 'the phone sees the computer list it just published');
assert.deepEqual(phoneOpened.peer, pcLists);
const pcAfterPhone = await readCompareSession(pc as unknown as ADb, pcClient, 'pc', pcOpened.sessionId);
assert.equal(pcAfterPhone.peerReady, true);
assert.deepEqual(pcAfterPhone.peer, phoneLists);
// a stale pointer (another generation) does not pull a device into yesterday's session
const pointer = cloud.docs.get('ledgerCompareCurrent/state');
assert.ok(pointer);
cloud.docs.set('ledgerCompareCurrent/state', { ...pointer, fields: { ...pointer.fields, generation: 7 } });
// the phone never opens a session of its own: with a stale pointer it is told to open it on the computer
await assert.rejects(() => openCompareSession(phone as unknown as ADb, phoneClient, 'android'), /من الكمبيوتر الأول/);
const afterStale = await openCompareSession(pc as unknown as ADb, pcClient, 'pc');
assert.notEqual(afterStale.sessionId, pcOpened.sessionId, 'a pointer from another generation opens a fresh session');
const phoneRejoined = await openCompareSession(phone as unknown as ADb, phoneClient, 'android');
assert.equal(phoneRejoined.sessionId, afterStale.sessionId, 'and the phone joins the new one');
console.log('PASS both devices open one comparison session without copying an id');

const createdByPc = await createCompareSession(pc as unknown as ADb, pcClient, 'pc');
const pcManifestPath = `ledgerCompare/${createdByPc.sessionId}`;
const pcManifest = cloud.docs.get(pcManifestPath);
assert.ok(pcManifest);
cloud.docs.set(pcManifestPath, { ...pcManifest, fields: { ...pcManifest.fields, protocol: 2 } });
await assert.rejects(() => publishCompareResponse(phone as unknown as ADb, phoneClient, 'android', createdByPc.sessionId), /جلسة المقارنة لا تخص جيل المزامنة الحالي أو هوية هذا الجهاز/);
cloud.docs.set(pcManifestPath, { ...pcManifest, fields: { ...pcManifest.fields, generation: 8 } });
await assert.rejects(() => publishCompareResponse(phone as unknown as ADb, phoneClient, 'android', createdByPc.sessionId), /جلسة المقارنة لا تخص جيل المزامنة الحالي أو هوية هذا الجهاز/);
cloud.docs.set(pcManifestPath, { ...pcManifest, fields: { ...pcManifest.fields, peerUid: 'wrong-phone-uid' } });
await assert.rejects(() => publishCompareResponse(phone as unknown as ADb, phoneClient, 'android', createdByPc.sessionId), /جلسة المقارنة لا تخص جيل المزامنة الحالي أو هوية هذا الجهاز/);
cloud.docs.set(pcManifestPath, pcManifest);
const phonePartner = await publishCompareResponse(phone as unknown as ADb, phoneClient, 'android', createdByPc.sessionId);
const pcCreator = await publishCompareResponse(pc as unknown as ADb, pcClient, 'pc', createdByPc.sessionId);
const pcView = await readCompareSession(pc as unknown as ADb, pcClient, 'pc', createdByPc.sessionId);
assert.equal(phonePartner.peerReady, true);
assert.equal(pcCreator.peerReady, true);
assert.equal(pcView.peerReady, true);
assert.deepEqual(phonePartner.peer, pcLists);
assert.deepEqual(pcCreator.peer, phoneLists);
assert.deepEqual(pcView.peer, phoneLists);
const diff = (left: CompareLists, right: CompareLists) => {
  let leftOnly = 0; let rightOnly = 0; let changed = 0;
  for (const tbl of tables) {
    const a = new Map(left[tbl].map((r) => [r.rowUid, JSON.stringify(r.tuple)]));
    const b = new Map(right[tbl].map((r) => [r.rowUid, JSON.stringify(r.tuple)]));
    for (const id of new Set([...a.keys(), ...b.keys()])) {
      if (!a.has(id)) rightOnly++;
      else if (!b.has(id)) leftOnly++;
      else if (a.get(id) !== b.get(id)) changed++;
    }
  }
  return { leftOnly, rightOnly, changed };
};
const actual = diff(phoneLists, pcLists);
if (phoneText && pcText) assert.deepEqual(actual, { leftOnly: 5, rightOnly: 7, changed: 0 });
const candidate = phoneLists.capital_transactions.find((row) => row.rowUid);
assert.ok(candidate);
assert.equal(await reJournalOwnedRows(phone as unknown as ADb, [{ tbl: 'capital_transactions', rowUid: candidate.rowUid }]), 1);
assert.equal(phone.journal.length, 1);
assert.equal(phone.journal[0]?.op, 'update');
assert.equal(phone.journal[0]?.actor, 'sync-compare');
const wireResponse = cloud.docs.get(`ledgerCompare/${created.sessionId}/responses/android`)!;
for (const tbl of tables) {
  const wireRows = JSON.parse(String(wireResponse.fields[tbl])) as Array<Record<string, unknown>>;
  assert.ok(wireRows.every((row) => !('displayName' in row)));
}
await assert.rejects(() => reJournalOwnedRows(phone as unknown as ADb, [{ tbl: 'capital_transactions', rowUid: 'missing-uid' }]));
assert.equal(phone.journal.length, 1);
const beforeOversize = cloud.docs.size;
const oversizeLists = { ...phoneLists, capital_transactions: [{ rowUid: 'too-large', tuple: { amount: 1, kind: 'x'.repeat(410_000), created_at: 'x' } }] };
const oversizePhone = new FixtureDb('android', 'phone-uid', 'pc-uid', 'phone-instance', 'pc-instance', oversizeLists);
await assert.rejects(() => createCompareSession(oversizePhone as unknown as ADb, cloud.client(oversizePhone), 'android'), /كبيرة جدًا/);
assert.equal(cloud.docs.size, beforeOversize);
const before = { phone: structuredClone(phoneLists), pc: structuredClone(pcLists), journal: phone.journal.length, cloudDocs: cloud.docs.size };
const secondPhone = await readCompareSession(phone as unknown as ADb, phoneClient, 'android', created.sessionId);
const secondPc = await readCompareSession(pc as unknown as ADb, pcClient, 'pc', created.sessionId);
assert.deepEqual(secondPhone.own, before.phone);
assert.deepEqual(secondPc.own, before.pc);
assert.equal(phone.journal.length, before.journal);
assert.equal(cloud.docs.size, before.cloudDocs);

const filtered: ChangeDocument = {
  id: 'filtered-test', protocol: 1, generation: 8, authorUid: 'stale', instance: 'old', seq: 1, device: 'android',
  tbl: 'capital_transactions', rowId: 99, op: 'update', at: '', row: null, uid: null, agreed: false,
  parents: '[]', base: '', changed: '[]', tombstone: false, acceptedAt: '',
};
await reportFilteredChanges(phone as unknown as ADb, 'android', [filtered, filtered], 9, 'phone-uid');
assert.equal(phone.reports.size, 1);
console.log(`PASS two-instance compare session; differences=${JSON.stringify(actual)} second read changed no ledger or journal state; one report per rejected row`);
