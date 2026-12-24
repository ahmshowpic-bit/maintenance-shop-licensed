/** Shared setup for the protocol-2 proofs: two real databases, the enforcing fake Firestore, three identities. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient, type FirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { claimShop, linkShop, startPairing, submitPairingRequest, type DeviceRole } from '../backend/src/core/sync/protocol';
import { firestoreExchange, type ExchangeContext } from '../backend/src/core/sync/firestore';
import { fakeFirestore } from './firestore_fake';

export const SHOP = 'shop-uid-1';

export interface Device {
  role: DeviceRole;
  db: NodeADb;
  uid: string;
  client: FirestoreClient;      // speaks as the device identity
  shopClient: FirestoreClient;  // speaks as the Google shop account
  ctx: ExchangeContext;
}

export async function makeWorld(): Promise<{
  fake: Awaited<ReturnType<typeof fakeFirestore>>;
  pc: Device; phone: Device;
  freshPhone(uid?: string): Device;
  freshPc(uid?: string): Device;
}> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'protocol2-'));
  const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
  const dir = path.join(process.cwd(), 'backend/src/migrations');
  const fake = await fakeFirestore({ enforceRules: true });
  const target = { projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url };
  let n = 0;
  const make = (role: DeviceRole, uid: string): Device => {
    n += 1;
    const opened = openDatabase({ path: path.join(tmp, `${role}-${n}.db`), key: crypto.randomBytes(32) });
    migrate({ db: opened.db, dir, capabilities: caps });
    const db = new NodeADb(opened.db);
    const client = createFirestoreClient(target);
    client.setShopId(SHOP);
    client.useToken(uid, uid);
    const shopClient = createFirestoreClient(target);
    shopClient.setShopId(SHOP);
    shopClient.useToken(SHOP, SHOP);
    return { role, db, uid, client, shopClient, ctx: { role, client, deviceUid: uid } };
  };
  const pc = make('pc', 'pc-uid-1');
  const phone = make('android', 'phone-uid-1');
  return {
    fake, pc, phone,
    freshPhone: (uid = `phone-uid-${Math.random().toString(36).slice(2, 8)}`) => make('android', uid),
    freshPc: (uid = `pc-uid-${Math.random().toString(36).slice(2, 8)}`) => make('pc', uid),
  };
}

/** PC claims the shop; returns the one-time recovery code. */
export async function claim(pc: Device): Promise<string> {
  await linkShop(pc.db, SHOP);
  const out = await claimShop(pc.db, pc.shopClient, pc.uid);
  if (!out.recoveryCodeOnce) throw new Error('claim returned no recovery code');
  return out.recoveryCodeOnce;
}

/** Full pairing: code on the PC screen, typed on the phone, PC tick approves + publishes, phone tick verifies. */
export async function pairAndBootstrap(pc: Device, phone: Device): Promise<void> {
  await linkShop(phone.db, SHOP);
  const { code } = await startPairing(pc.db, pc.client);
  await submitPairingRequest(phone.db, phone.client, phone.uid, code);
  await firestoreExchange(pc.db, pc.ctx);       // approve + publish snapshot
  await firestoreExchange(phone.db, phone.ctx); // download + verify + ack
  await firestoreExchange(pc.db, pc.ctx);       // see ack, mark verified, prune chunks
}

/** A device on a database this caller created, for tests that need the file path (the sync engine's worker opens it). */
export function makeDevice(dir: string, role: DeviceRole, uid: string, shopId = SHOP, key: Buffer = crypto.randomBytes(32)): Device {
  const opened = openDatabase({ path: path.join(dir, `${role}-${uid}.db`), key });
  migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
  const db = new NodeADb(opened.db);
  const client = createFirestoreClient({ projectId: 'demo-shop', apiKey: 'unused', baseUrl: process.env.FM_FAKE_URL ?? '' });
  client.setShopId(shopId);
  client.useToken(uid, uid);
  const shopClient = createFirestoreClient({ projectId: 'demo-shop', apiKey: 'unused', baseUrl: process.env.FM_FAKE_URL ?? '' });
  shopClient.setShopId(shopId);
  shopClient.useToken(shopId, shopId);
  return { role, db, uid, client, shopClient, ctx: { role, client, deviceUid: uid } };
}

export const count = async (db: NodeADb, sql: string, ...args: unknown[]): Promise<number> =>
  ((await db.get<{ n: number }>(sql, ...args))?.n ?? 0);

export function checker(): { check: (n: string, c: boolean, x?: string) => void; done: () => void } {
  let pass = 0, fail = 0;
  return {
    check: (n, c, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; },
    done: () => { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); },
  };
}
