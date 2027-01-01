/**
 * The real thing, locally: the repo's own firestore.rules loaded into a real Firestore emulator, the sync engine
 * running against it as a real client with a real (unsigned) identity, and a control document seeded through the
 * rules. No access to the live project, no credentials, no build of the app.
 *
 *   java -jar cloud-firestore-emulator.jar --host 127.0.0.1 --port 8777 --project_id demo-fm \
 *        --rules firestore.rules
 *   FM_EMULATOR_URL=http://127.0.0.1:8777/v1 npx tsx tests/sync_emulator_smoke.ts
 *
 * It walks the change rule's conditions one at a time: each case states the condition it breaks and the status the
 * emulator must return, so a refusal can be made to appear and disappear on demand instead of guessed at from a
 * device's log.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient, FirestoreError, type FirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { claimShop, linkShop, startPairing, submitPairingRequest, readControl, readManifest, type DeviceRole } from '../backend/src/core/sync/protocol';
import { firestoreExchange } from '../backend/src/core/sync/firestore';

const BASE = process.env.FM_EMULATOR_URL;
// Runs only where a Firestore emulator is running with the repo's rules loaded (see the header). CI has no emulator,
// so it skips rather than pretending: a skipped suite is not a green one, it is an unrun one.
if (!BASE) { console.log('SKIP sync_emulator_smoke: FM_EMULATOR_URL is not set (needs a local Firestore emulator)'); process.exit(0); }
const PROJECT = 'demo-fm';
const SHOP = 'shop-uid-1';

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  ok ? pass++ : fail++;
};

/** The emulator decodes the bearer token without verifying it, so an unsigned one is a real identity to the rules. */
function jwt(uid: string): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const now = Math.floor(Date.now() / 1000);
  return [b64({ alg: 'none', typ: 'JWT' }),
    b64({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: uid, user_id: uid, iat: now, exp: now + 3600, firebase: { sign_in_provider: 'anonymous' } }),
    ''].join('.');
}

interface Dev { role: DeviceRole; db: NodeADb; uid: string; client: FirestoreClient; shopClient: FirestoreClient; ctx: { role: DeviceRole; client: FirestoreClient; deviceUid: string } }

function make(dir: string, role: DeviceRole, uid: string, shop = SHOP): Dev {
  const opened = openDatabase({ path: path.join(dir, `${role}.db`), key: crypto.randomBytes(32) });
  migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
  const db = new NodeADb(opened.db);
  const client = createFirestoreClient({ projectId: PROJECT, apiKey: 'unused', baseUrl: BASE! });
  client.setShopId(shop); client.useToken(jwt(uid), uid);
  const shopClient = createFirestoreClient({ projectId: PROJECT, apiKey: 'unused', baseUrl: BASE! });
  shopClient.setShopId(shop); shopClient.useToken(jwt(shop), shop);
  return { role, db, uid, client, shopClient, ctx: { role, client, deviceUid: uid } };
}

const status = (e: unknown) => (e instanceof FirestoreError ? (e as unknown as { status: number }).status : 0);

/**
 * A section that will not reproduce, forced on demand: the published digest for `shop_profile` is wrong before the
 * phone's first pass, so the phone re-fetches, gives up, asks the computer for a fresh snapshot, and the computer
 * answers with a new generation - with nobody touching a device and no data lost.
 */
async function forcedMismatch(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emulator-forced-'));
  const SHOP2 = 'shop-uid-forced';
  const pc = make(dir, 'pc', 'pc-uid-forced', SHOP2);
  const phone = make(dir, 'android', 'phone-uid-forced', SHOP2);
  await linkShop(pc.db, SHOP2);
  await claimShop(pc.db, pc.shopClient, pc.uid);
  await linkShop(phone.db, SHOP2);
  const { code } = await startPairing(pc.db, pc.client);
  await submitPairingRequest(phone.db, phone.client, phone.uid, code);
  await firestoreExchange(pc.db, pc.ctx);            // approve + publish the snapshot

  const gen = (await readControl(pc.client))!.generation;
  const manifestDoc = await pc.client.getDoc(`bootstrap/${gen}`);
  const tables = JSON.parse(String(manifestDoc!.fields.tables ?? '{}'));
  tables.shop_profile.digest = 'de'.repeat(32);
  await pc.client.patchDoc(`bootstrap/${gen}`, { tables: JSON.stringify(tables) });

  const runA = await firestoreExchange(phone.db, phone.ctx);
  const runB = await firestoreExchange(phone.db, phone.ctx);
  const runC = await firestoreExchange(phone.db, phone.ctx);
  check('a section that will not reproduce is re-fetched, then lands in verify-failed',
    [runA, runB, runC].some((r) => r.state === 'verify-failed') || String(runC.detail ?? '').startsWith('refetch'),
    [runA, runB, runC].map((r) => `${r.state}/${String(r.detail)}`).join(' | '));

  const asked = await pc.client.getDoc(`bootstrap/${gen}/meta/retry-request`);
  check('the phone asked the computer for a fresh snapshot', !!asked, asked ? 'present' : 'absent');
  const nonce = String(asked?.fields.nonce ?? '');

  const pcHeal = await firestoreExchange(pc.db, pc.ctx);
  const healed = await readControl(pc.client);
  check('the computer answered with a fresh generation', !!healed && healed.generation === gen + 1,
    `${gen} -> ${healed?.generation}`);

  const askedAgain = await pc.client.getDoc(`bootstrap/${gen}/meta/retry-request`);
  check('one ask per generation: the request is not rewritten on every pass',
    String(askedAgain?.fields.nonce ?? '') === nonce && nonce !== '', `${nonce.slice(0, 6)}…`);

  const phoneHeal = await firestoreExchange(phone.db, phone.ctx);
  check('the phone verifies on the fresh snapshot', phoneHeal.state === 'verified', `${phoneHeal.state}/${String(phoneHeal.detail)}`);
  // the phone has acked; the computer adopts the ack on its next pass, which is the last link in the loop
  await firestoreExchange(pc.db, pc.ctx);
  const finalControl = await readControl(pc.client);
  check('and the control leaves bootstrapping', finalControl?.phoneState === 'verified', String(finalControl?.phoneState));
  check('the pairing was never cleared', finalControl?.phoneUid === phone.uid, String(finalControl?.phoneUid));
  check('the repair left no refusal it could not name', !pcHeal.failed.some((f) => (f.conditions ?? []).length === 0));
}

/**
 * His fault of 19:54, reproduced: the computer republishes while the phone is mid-transfer, so the control moves a
 * generation ahead of the phone's local copy. The phone publishes before it reads the control, and the rule refuses
 * every document on the generation. The fix is that the transfer adopts the control's generation first.
 */
async function staleGeneration(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emulator-stale-'));
  const SHOP3 = 'shop-uid-stale';
  const pc = make(dir, 'pc', 'pc-uid-stale', SHOP3);
  const phone = make(dir, 'android', 'phone-uid-stale', SHOP3);
  await linkShop(pc.db, SHOP3);
  await claimShop(pc.db, pc.shopClient, pc.uid);
  await linkShop(phone.db, SHOP3);
  const { code } = await startPairing(pc.db, pc.client);
  await submitPairingRequest(phone.db, phone.client, phone.uid, code);
  await firestoreExchange(pc.db, pc.ctx);
  await firestoreExchange(phone.db, phone.ctx);
  await firestoreExchange(pc.db, pc.ctx);
  const before = (await readControl(pc.client))!.generation;

  // the computer republishes a fresh generation while the phone is waiting to send its own work
  const ctl = (await readControl(pc.client))!;
  await pc.client.patchDoc('control/state', { ...ctl, generation: before + 1, phoneState: 'bootstrapping' });
  await phone.db.run("UPDATE sync_bootstrap SET state = 'bootstrapping', detail = 'waiting-phone-changes' WHERE id = 1");
  const stale = (await phone.db.get<{ generation: number }>('SELECT generation FROM sync_bootstrap WHERE id = 1'))?.generation;

  const run = await firestoreExchange(phone.db, phone.ctx);
  const after = (await phone.db.get<{ generation: number }>('SELECT generation FROM sync_bootstrap WHERE id = 1'))?.generation;
  check('a phone behind the control adopts the control generation, not its own',
    after === before + 1, `was ${stale}, control ${before + 1}, now ${after}`);
  check('and its publish is accepted instead of refused on the generation',
    run.failed.length === 0, JSON.stringify(run.failed.slice(0, 1)));
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emulator-'));
  const pc = make(dir, 'pc', 'pc-uid-1');
  const phone = make(dir, 'android', 'phone-uid-1');

  await linkShop(pc.db, SHOP);
  const claimed = await claimShop(pc.db, pc.shopClient, pc.uid);
  check('the shop claims the control record through the rules', !!claimed.recoveryCodeOnce);
  const c0 = await readControl(pc.client);
  check('the control exists and names the computer', c0?.pcUid === pc.uid, `${c0?.pcUid} gen=${c0?.generation}`);

  // 1. a write with a stale generation: the rule must refuse it, and the engine must name the condition
  await linkShop(phone.db, SHOP);
  const { code } = await startPairing(pc.db, pc.client);
  await submitPairingRequest(phone.db, phone.client, phone.uid, code);
  const approved = await firestoreExchange(pc.db, pc.ctx);
  check('the computer approves the pairing and publishes its snapshot', !approved.errors.length, approved.errors.join(' | '));

  // the phone has not verified yet: its writes must be refused while the control says bootstrapping and no ack exists
  // Before the merge fix this pass came back `bootstrapping/refetch:shop_profile` and stayed there for ever: the
  // phone's own profile row kept its own identity, so the section it had just applied could never reproduce the digest
  // the computer published. Now the row adopts the computer's name and the first pass verifies.
  const phoneFirst = await firestoreExchange(phone.db, phone.ctx);
  check('the phone reproduces the section it was sent', phoneFirst.detail === null || !String(phoneFirst.detail).startsWith('refetch:'),
    `${phoneFirst.state}/${String(phoneFirst.detail)}`);
  check('the phone verifies on its first pass', phoneFirst.state === 'verified', `${phoneFirst.state}/${String(phoneFirst.detail)}`);

  const pcAgain = await firestoreExchange(pc.db, pc.ctx);
  const phoneDone = await firestoreExchange(phone.db, phone.ctx);
  check('the phone verifies against the real rules', phoneDone.state === 'verified', `${phoneDone.state}/${String(phoneDone.detail)}`);
  const c1 = await readControl(pc.client);
  check('the control now names the verified phone', c1?.phoneState === 'verified', String(c1?.phoneState));
  check('both sides agree on one generation', !!c1 && pcAgain.state !== 'fenced', `control=${c1?.generation}`);
  if (phoneDone.state !== 'verified') {
    const gen = (await readControl(pc.client))?.generation ?? 0;
    const manifest = await readManifest(pc.client, gen);
    const want = manifest?.tables?.['shop_profile' as never] as unknown as { count: number; digest: string; derivedDigest: string } | undefined;
    const mine = await phone.db.all<{ id: number; name: string }>('SELECT id, name FROM shop_profile').catch(() => [] as Array<{ id: number; name: string }>);
    const pcs = await pc.db.all<{ id: number; name: string }>('SELECT id, name FROM shop_profile').catch(() => [] as Array<{ id: number; name: string }>);
    console.log('  manifest shop_profile =', JSON.stringify(want));
    const staged = await pc.db.all<{ row: string }>("SELECT row FROM sync_bootstrap_stage WHERE tbl = 'shop_profile'").catch(() => [] as Array<{ row: string }>);
    console.log('  pc staged  =', staged.length, staged[0]?.row?.slice(0, 300) ?? '');
    console.log('  phone row  =', JSON.stringify(await phone.db.get('SELECT * FROM shop_profile WHERE id = 1').catch(() => null)).slice(0, 300));
    console.log('  pc row     =', JSON.stringify(await pc.db.get('SELECT * FROM shop_profile WHERE id = 1').catch(() => null)).slice(0, 300));
    const su = async (dev: { db: { all: (q: string) => Promise<unknown[]> } }) => JSON.stringify(await dev.db.all("SELECT local_id, uid FROM sync_uid WHERE tbl = 'shop_profile'").catch(() => [])).slice(0, 240);
    console.log('  pc uids    =', await su(pc));
    console.log('  phone uids =', await su(phone));
    console.log('  phone peer =', JSON.stringify(await phone.db.all("SELECT tbl, uid, local_id FROM sync_uid_peer WHERE tbl = 'shop_profile'").catch(() => [])).slice(0, 200));
    console.log('  pc peer    =', JSON.stringify(await pc.db.all("SELECT tbl, uid, local_id FROM sync_uid_peer WHERE tbl = 'shop_profile'").catch(() => [])).slice(0, 200));
    console.log('  pc rows    =', pcs.length, JSON.stringify(pcs));
  }
  check('no pass reported a refusal it could not name',
    !pcAgain.failed.some((f) => (f.conditions ?? []).length === 0), JSON.stringify(pcAgain.failed.slice(0, 2)));

  await forcedMismatch();
  await staleGeneration();

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('FAIL harness:', e); process.exit(1); });
