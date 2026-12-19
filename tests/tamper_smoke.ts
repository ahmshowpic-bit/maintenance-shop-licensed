// Run: npx tsx tests/tamper_smoke.ts — adversarial proofs for the layered offline tamper protection:
// signed device-bound license, three sealed last-use marker slots, trusted time, persistent PIN lockout, update digest.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALL_FEATURES, assertLicenseKeyIntegrity, extractLicense, featuresOf, licenseHashOf, verifyLicenseText, type PublicJwk } from '../backend/src/core/license/license';
import { gateOpen, type LicenseGateName } from '../shared/types/license';
import { makeDeviceId } from '../backend/src/core/license/deviceId';
import { LICENSE_PUBLIC_KEY } from '../backend/src/core/license/publicKey';
import { LicenseService, MemoryLicenseStorage } from '../backend/src/core/license/licenseService';
import { mergeLocalLock } from '../backend/src/core/database/restoreMerge';
import { PinService } from '../backend/src/modules/settings/pin.service';
import { StaffService } from '../backend/src/modules/settings/staff.service';
import { FileLicenseStorage } from '../electron/license-storage';
import { licenseGuard } from '../backend/src/core/middleware/licenseGuard';
import { componentsFromCim, hardwareFingerprint, type HardwareComponents } from '../backend/src/core/license/hardware';
import { SyncService } from '../backend/src/modules/sync/sync.service';
import { downloadInstallerResumable } from '../electron/update-download';

const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');
let passed = 0;
const t = (s: string) => { passed++; console.log(`  ✓ ${s}`); };

(async () => {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const j = await crypto.subtle.exportKey('jwk', kp.publicKey);
  const pub: PublicJwk = { kty: 'EC', crv: 'P-256', x: j.x!, y: j.y! };
  const dev = makeDeviceId('tamper-machine');
  const issue = async (o: { d?: string; e: string; k?: number; i?: string }) => {
    const p = b64u(new TextEncoder().encode(JSON.stringify({ v: 1, d: o.d ?? dev, n: 'محل', i: o.i ?? '2026-10-14', e: o.e, k: o.k ?? 1 })));
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, new TextEncoder().encode(p));
    return `LIC1.${p}.${b64u(new Uint8Array(sig))}`;
  };
  const lic = await issue({ e: '2027-10-14' });
  const T0 = new Date(2026, 9, 14, 10, 0, 0).getTime();
  // Cross-vector helpers mirroring the license tool (license-core.js) with this
  // throwaway key: LIC1 signs the payload segment alone, LIC2 signs
  // UTF-8 "LIC2." + segment; nonce is 16 bytes base64url; x is start of the
  // expiry day; final payload order is {v,d,n,i,e,k,t,x,nonce,p,pl[,hw],f,fv}.
  const NONCE = b64u(new Uint8Array(16).map((_, i) => i + 1));
  const NONCE2 = b64u(new Uint8Array(16).map((_, i) => 101 + i));
  const startOfDay = (y: number, m: number, d: number) => new Date(y, m - 1, d).getTime();
  const signTool = async (payload: Record<string, unknown>, prefix = 'LIC2') => {
    const seg = b64u(new TextEncoder().encode(JSON.stringify(payload)));
    const signed = prefix === 'LIC2' ? `LIC2.${seg}` : seg;
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, new TextEncoder().encode(signed));
    return `${prefix}.${seg}.${b64u(new Uint8Array(sig))}`;
  };
  /** Final-spec LIC2 payload exactly as buildPayloadV2 emits it (term, all 11, fv:2 unless overridden). */
  const toolPayload = (extra: Record<string, unknown> = {}): Record<string, unknown> => {
    const pl = (extra.pl as string | undefined) ?? 'term';
    const e = (extra.e as string | undefined) ?? (pl === 'lifetime' ? '9999-12-31' : '2027-10-14');
    const [ey, em, ed] = e.split('-').map(Number) as [number, number, number];
    return {
      v: 2, d: dev, n: 'محل', i: '2026-10-14', e, k: 2, t: T0, x: startOfDay(ey, em, ed),
      nonce: NONCE, p: 1, pl, f: [...ALL_FEATURES], fv: 2, ...extra,
    };
  };
  let clock = T0;
  const now = () => new Date(clock);

  // key fingerprint: shipped key passes, a swapped key is caught
  assert.doesNotThrow(() => assertLicenseKeyIntegrity(LICENSE_PUBLIC_KEY));
  assert.throws(() => assertLicenseKeyIntegrity(pub));
  t('license public-key fingerprint asserted');

  // ---- file storage with a fake DPAPI seal ----
  const seal = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`SEALED:${s}`, 'utf8'),
    decryptString: (b: Buffer) => {
      const s = b.toString('utf8');
      if (!s.startsWith('SEALED:')) throw new Error('cannot unseal');
      return s.slice(7);
    },
  };
  const freshDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tamper-'));
  const svcIn = (dir: string) => new LicenseService({ deviceId: dev, storage: new FileLicenseStorage(dir, seal as never), pub, now });
  const activatedDir = () => {
    const dir = freshDir();
    clock = T0;
    assert.equal(svcIn(dir).activate(lic).state, 'active');
    clock = T0 + 3600e3;
    svcIn(dir).refresh();                       // counter advances in all three slots
    return dir;
  };
  const slotFiles = (dir: string) => [path.join(dir, 'license.seen'), path.join(dir, 'license.state.json')];
  const editEmbedded = (dir: string, fn: (o: Record<string, unknown>) => void) => {
    const f = path.join(dir, 'license.json');
    const o = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
    fn(o);
    fs.writeFileSync(f, JSON.stringify(o));
  };

  // baseline + restart
  {
    const dir = activatedDir();
    assert.equal(svcIn(dir).status().state, 'active');
    for (const f of [...slotFiles(dir), path.join(dir, 'license.json')]) assert.ok(fs.existsSync(f));
    t('three marker slots written, survives restart');
  }

  // delete each slot -> view-only tamper state, never a bypass
  for (const which of [0, 1, 2]) {
    const dir = activatedDir();
    if (which < 2) fs.rmSync(slotFiles(dir)[which]!);
    else editEmbedded(dir, (o) => { delete o.seen; });
    const svc = svcIn(dir);
    const s = svc.status();
    assert.equal(s.state, 'clock', `slot ${which} deleted`);
    assert.match(s.message, /العرض فقط/);
    assert.equal(svc.quarantined, true, `slot ${which} deleted quarantines`);
    assert.equal(new FileLicenseStorage(dir, seal as never).readLicense(), null, 'no usable license remains');
  }
  t('deleting any one marker slot -> view-only');

  // corrupt each slot -> view-only
  for (const which of [0, 1, 2]) {
    const dir = activatedDir();
    if (which < 2) fs.writeFileSync(slotFiles(dir)[which]!, '{"enc":true,"v":"AAAA"}');
    else editEmbedded(dir, (o) => { o.seen = { enc: true, v: 'AAAA' }; });
    const svc = svcIn(dir);
    assert.equal(svc.status().state, 'clock', `slot ${which} corrupted`);
    assert.equal(svc.quarantined, true);
    assert.equal(new FileLicenseStorage(dir, seal as never).readLicense(), null);
  }
  t('corrupting any one marker slot -> view-only');

  // delete every marker, keep the license -> view-only (owner remedy: re-enter the code)
  {
    const dir = activatedDir();
    for (const f of slotFiles(dir)) fs.rmSync(f);
    editEmbedded(dir, (o) => { delete o.seen; });
    assert.equal(svcIn(dir).status().state, 'clock');
    assert.equal(svcIn(dir).activate(lic).state, 'active');
    t('all markers deleted -> view-only, valid code re-activates');
  }

  // counter rollback in one slot: diff > 1 is tampering, diff == 1 is a crash mid-write
  {
    const dir = activatedDir();
    const storage = new FileLicenseStorage(dir, seal as never);
    const cur = storage.readMarkers()[0];
    assert.ok(cur?.state === 'ok');
    const writeSlot = (counter: number, ms: number) => fs.writeFileSync(slotFiles(dir)[0]!,
      JSON.stringify({ enc: true, v: seal.encryptString(JSON.stringify({ ms, counter, licenseHash: licenseHashOf(lic) })).toString('base64') }));
    writeSlot(cur.marker.counter - 1, cur.marker.ms - 3600e3);
    const healed = svcIn(dir);
    assert.equal(healed.status().state, 'active', 'counter diff 1 tolerated');
    assert.equal(healed.quarantined, false, 'crash tolerance never quarantines');
    assert.equal(new FileLicenseStorage(dir, seal as never).readLicense(), lic);
    clock += 11 * 60e3;
    healed.refresh();                                    // next persist re-seals every slot at one counter
    const slots = new FileLicenseStorage(dir, seal as never).readMarkers();
    assert.ok(slots.every((x) => x.state === 'ok'));
    assert.equal(new Set(slots.map((x) => (x.state === 'ok' ? x.marker.counter : -1))).size, 1, 'slots healed to one counter');
    clock = T0 + 3600e3;
    writeSlot(cur.marker.counter - 5, cur.marker.ms - 5 * 3600e3);
    const rolled = svcIn(dir);
    assert.equal(rolled.status().state, 'clock', 'counter rolled back');
    assert.equal(rolled.quarantined, true);
    assert.equal(new FileLicenseStorage(dir, seal as never).readLicense(), null);
    t('counter rollback beyond crash tolerance -> view-only');
  }

  // edited license / copied from another device / expired code reinstalled
  {
    const dir = activatedDir();
    const parts = lic.split('.');
    const forged = { ...JSON.parse(Buffer.from(parts[1]!, 'base64url').toString()), e: '2099-01-01' };
    editEmbedded(dir, (o) => { o.license = `LIC1.${b64u(new TextEncoder().encode(JSON.stringify(forged)))}.${parts[2]}`; });
    const edited = svcIn(dir);
    assert.equal(edited.status().state, 'clock', 'edited license is view-only, not an activation-only lockout');
    assert.match(edited.status().message, /العرض فقط/);
    assert.equal(edited.quarantined, true);
    assert.equal(new FileLicenseStorage(dir, seal as never).readLicense(), null, 'forged license wiped from usable storage');
    assert.equal(await edited.recoverClock(async () => clock), false, 'trusted time never restores a forged license');
    assert.equal(edited.quarantined, true);
    assert.equal(svcIn(dir).activate(lic).state, 'active', 'genuine code recovers');
    assert.equal(new FileLicenseStorage(dir, seal as never).readQuarantinedLicense(), null, 'quarantine cleared on recovery');
    const other = await issue({ d: makeDeviceId('someone-else'), e: '2027-10-14' });
    assert.throws(() => svcIn(dir).activate(other), /جهاز آخر/);
    const stale = await issue({ i: '2026-09-01', e: '2026-10-01' });
    assert.throws(() => svcIn(dir).activate(stale), /منتهي/);
    clock = new Date(2027, 9, 20).getTime();                     // after expiry: view-only, old code cannot revive it
    assert.equal(svcIn(dir).status().state, 'expired');
    assert.throws(() => svcIn(dir).activate(lic), /منتهي/);
    clock = T0 + 3600e3;
    t('edited license invalid, other-device and expired codes rejected');
  }

  // clock rollback; activation cannot bless a rolled-back clock, fixing the clock can
  {
    const dir = activatedDir();
    clock = T0 - 9 * 864e5;
    assert.equal(svcIn(dir).status().state, 'clock');
    assert.throws(() => svcIn(dir).activate(lic), /أقدم من آخر استخدام/);
    assert.equal(svcIn(dir).status().state, 'clock');
    clock = T0 + 3600e3;
    assert.equal(svcIn(dir).activate(lic).state, 'active');
    t('clock rollback -> view-only; code refused until clock corrected');
  }

  // tamper + rolled-back clock: code refused; trusted time agreeing with the PC clears tamper, disagreeing does not
  {
    const dir = activatedDir();
    fs.rmSync(slotFiles(dir)[1]!);
    clock = T0 - 9 * 864e5;
    const svc = svcIn(dir);
    assert.equal(svc.status().state, 'clock');
    assert.throws(() => svc.activate(lic), /أقدم/);
    assert.equal(await svc.recoverClock(async () => T0 + 3600e3), false);   // server says PC clock really is wrong
    assert.equal(svc.status().state, 'clock');
    assert.equal(svc.quarantined, true, 'refused recoveries leave the quarantine intact');
    assert.equal(new FileLicenseStorage(dir, seal as never).readLicense(), null);
    assert.equal(new FileLicenseStorage(dir, seal as never).readQuarantinedLicense(), lic);
    clock = T0 + 3600e3;
    assert.equal(await svc.recoverClock(async () => clock + 60e3), true);   // server agrees: license restored, markers re-sealed
    assert.equal(svc.status().state, 'active');
    assert.equal(svc.quarantined, false);
    assert.equal(new FileLicenseStorage(dir, seal as never).readLicense(), lic, 'trusted agreement restores the quarantined license');
    assert.equal(svcIn(dir).status().state, 'active');
    t('tamper cleared only by trusted-time agreement or a code at a sane clock');
  }

  // legacy single-marker install: seeded on first refresh, no false lock; legacy + rollback still caught
  {
    const dir = freshDir();
    clock = T0;
    const storage = new FileLicenseStorage(dir, seal as never);
    storage.writeLicense(lic);
    fs.writeFileSync(path.join(dir, 'license.seen'),
      JSON.stringify({ enc: true, v: seal.encryptString(String(T0)).toString('base64') }));
    const svc = svcIn(dir);
    assert.equal(svc.status().state, 'active');
    assert.equal(svc.quarantined, false, 'legacy seeding never quarantines');
    assert.equal(svc.refresh().state, 'active');
    assert.equal(storage.readLicense(), lic);
    assert.ok(storage.readMarkers().every((s) => s.state === 'ok'), 'all slots seeded');
    assert.equal(svcIn(dir).status().state, 'active');
    const dir2 = freshDir();
    const st2 = new FileLicenseStorage(dir2, seal as never);
    st2.writeLicense(lic);
    fs.writeFileSync(path.join(dir2, 'license.seen'),
      JSON.stringify({ enc: true, v: seal.encryptString(String(T0)).toString('base64') }));
    clock = T0 - 9 * 864e5;
    assert.equal(svcIn(dir2).status().state, 'clock');
    clock = T0;
    t('legacy single marker seeds the other slots, no false lock');
  }

  // fresh install: no license, stray corrupt slot -> simply not activated, no tamper state
  {
    const dir = freshDir();
    fs.writeFileSync(path.join(dir, 'license.seen'), 'garbage');
    assert.equal(svcIn(dir).status().state, 'none');
    assert.equal(svcIn(dir).quarantined, false, 'fresh install is not a quarantine');
    assert.equal(svcIn(dir).activate(lic).state, 'active');
    t('fresh/no license: no tamper lock');
  }

  // opportunistic trusted time: server well ahead -> view-only; offline -> unchanged; agreement clears
  {
    clock = T0;
    const storage = new MemoryLicenseStorage();
    const svc = new LicenseService({ deviceId: dev, storage, pub, now });
    svc.activate(lic);
    assert.equal(await svc.checkTrustedTime(async () => null), false);
    assert.equal(svc.status().state, 'active');
    assert.equal(await svc.checkTrustedTime(async () => { throw new Error('offline'); }), false);
    assert.equal(await svc.checkTrustedTime(async () => clock + 2 * 864e5), true);
    assert.equal(svc.status().state, 'clock');
    assert.equal(await svc.checkTrustedTime(async () => clock + 60e3), false);
    assert.equal(svc.status().state, 'active');
    t('trusted time ahead -> view-only; offline never required');
  }

  // older-code rollback: max activation number (k) is sealed in the markers; equal k reinstalls, lower k is refused
  {
    const dir = freshDir();
    clock = T0;
    const k1 = await issue({ e: '2027-10-14', k: 1 });
    const k2 = await issue({ e: '2028-10-14', k: 2 });
    assert.equal(svcIn(dir).activate(k2).state, 'active');
    assert.throws(() => svcIn(dir).activate(k1), /أقدم من آخر كود/);          // older code, even though unexpired
    assert.equal(svcIn(dir).activate(k2).state, 'active');                    // same code reinstall: fine
    editEmbedded(dir, (o) => { o.license = k1; });                             // stored license swapped back by hand
    const swapped = svcIn(dir);
    const s = swapped.status();
    assert.equal(s.state, 'clock');
    assert.match(s.message, /أقدم من آخر كود/);
    assert.equal(swapped.quarantined, true);
    assert.equal(new FileLicenseStorage(dir, seal as never).readLicense(), null, 'older code wiped from usable storage');
    assert.equal(await swapped.recoverClock(async () => clock), false, 'trusted time never restores an older code');
    assert.throws(() => swapped.activate(k1), /أقدم من آخر كود/);
    assert.equal(swapped.quarantined, true);
    assert.equal(svcIn(dir).activate(k2).state, 'active');                    // newest code restores it
    const k3 = await issue({ e: '2029-10-14', k: 3 });
    assert.equal(svcIn(dir).activate(k3).state, 'active');
    assert.throws(() => svcIn(dir).activate(k2), /أقدم من آخر كود/);
    t('older activation code rejected/view-only, equal code reinstalls');
  }

  // ---- payload v2 (LIC2) alongside v1 (LIC1): same expiry/clock/max-k/marker logic ----
  {
    clock = T0;
    const issuedMs = T0;                                            // 2026-10-14 10:00 local
    const expiryMs = startOfDay(2027, 10, 14);                       // x = start of the expiry day
    // pre-plan legacy LIC2 (no pl/hw/f): implicit term, every feature open
    const v2: Record<string, unknown> = { v: 2, d: dev, n: 'محل', i: '2026-10-14', e: '2027-10-14', k: 2, t: issuedMs, x: expiryMs, nonce: NONCE, p: 1 };
    const sign = signTool;
    const omit = (payload: Record<string, unknown>, key: string) => { const c = { ...payload }; delete c[key]; return c; };
    const lic2 = await sign(v2);

    // valid v2 verifies with every field intact, extracts from a pasted message, and v1 still verifies
    const verified = verifyLicenseText(lic2, pub);
    assert.ok(verified.ok && verified.payload.v === 2);
    assert.deepEqual(verified.payload, v2);
    assert.equal(extractLicense(`كود التفعيل:\n${lic2.slice(0, 40)}\n${lic2.slice(40)}`), lic2);
    const verifiedV1 = verifyLicenseText(lic, pub);
    assert.ok(verifiedV1.ok && verifiedV1.payload.v === 1);
    // boundary the format allows: first activation k=1, p=0
    assert.ok(verifyLicenseText(await sign({ ...v2, k: 1, p: 0 }), pub).ok);
    // final-spec cross-vector: exact tool payload {..,pl,f,fv:2} verifies, features are the 11 tool names
    const finalLic = await signTool(toolPayload({ f: ['sync', 'repairs', 'backup'] }));
    const finalVerified = verifyLicenseText(finalLic, pub);
    assert.ok(finalVerified.ok && finalVerified.payload.v === 2);
    assert.deepEqual(featuresOf(finalVerified.payload), ['sync', 'repairs', 'backup']);
    // domain separation cross-vectors: LIC2 signed over the segment alone (the old
    // Windows expectation) and LIC1 signed over "LIC1."+segment both fail signature
    const segOnly = async (payload: Record<string, unknown>, prefix: string, signedText: (seg: string) => string) => {
      const seg = b64u(new TextEncoder().encode(JSON.stringify(payload)));
      const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, new TextEncoder().encode(signedText(seg)));
      return `${prefix}.${seg}.${b64u(new Uint8Array(sig))}`;
    };
    assert.deepEqual(verifyLicenseText(await segOnly(toolPayload(), 'LIC2', (seg) => seg), pub),
      { ok: false, reason: 'signature' }, 'LIC2 without domain separation');
    assert.deepEqual(verifyLicenseText(await segOnly({ v: 1, d: dev, n: 'محل', i: '2026-10-14', e: '2027-10-14', k: 1 }, 'LIC1', (seg) => `LIC1.${seg}`), pub),
      { ok: false, reason: 'signature' }, 'LIC1 with domain separation');
    t('cross-vector: LIC2 signs "LIC2."+segment, LIC1 segment only, never cross-verify');

    // activation, max-k, clock rollback and expiry behave exactly as for v1, across both formats
    const dir = freshDir();
    assert.equal(svcIn(dir).activate(lic).state, 'active');                    // v1 k=1 first
    assert.equal(svcIn(dir).activate(lic2).state, 'active');                   // v2 k=2 renewal
    assert.equal(svcIn(dir).status().activations, 2);
    assert.throws(() => svcIn(dir).activate(lic), /أقدم من آخر كود/);           // older v1 cannot replace v2
    assert.equal(svcIn(dir).activate(lic2).state, 'active');                   // equal k reinstalls
    clock = T0 - 9 * 864e5;
    assert.equal(svcIn(dir).status().state, 'clock');                          // rollback still caught
    clock = new Date(2027, 9, 20).getTime();
    assert.equal(svcIn(dir).status().state, 'expired');                        // expiry still by e
    assert.throws(() => svcIn(dir).activate(lic2), /منتهي/);
    clock = T0;
    assert.equal(svcIn(dir).status().state, 'active');
    t('LIC2 v2 accepted (incl. p=0, pre-plan legacy); v1 compat, max-k/clock/expiry unchanged');

    // unsigned tamper: editing any single field (or dropping it) breaks the signature
    const [, payload2, sig2] = lic2.split('.') as [string, string, string];
    const tampered: Record<string, unknown> = {
      v: 3, d: makeDeviceId('someone-else'), n: 'محل آخر', i: '2026-10-15', e: '2028-10-14',
      k: 99, t: issuedMs + 864e5, x: expiryMs + 864e5, nonce: NONCE2, p: 0,
    };
    for (const [field, value] of Object.entries(tampered)) {
      for (const payload of [{ ...v2, [field]: value }, omit(v2, field)]) {
        const forged = `LIC2.${b64u(new TextEncoder().encode(JSON.stringify(payload)))}.${sig2}`;
        assert.deepEqual(verifyLicenseText(forged, pub), { ok: false, reason: 'signature' }, `tampered ${field}`);
      }
    }
    // relabelling the prefix breaks the domain-separated signature itself
    assert.deepEqual(verifyLicenseText(`LIC1.${payload2}.${sig2}`, pub), { ok: false, reason: 'signature' });
    assert.deepEqual(verifyLicenseText(`LIC3.${payload2}.${sig2}`, pub), { ok: false, reason: 'format' });
    const flippedSig = (sig2[0] === 'A' ? 'B' : 'A') + sig2.slice(1);
    assert.deepEqual(verifyLicenseText(`LIC2.${payload2}.${flippedSig}`, pub), { ok: false, reason: 'signature' });
    t('LIC2 tampering any field (edit or delete), prefix relabel, or signature -> rejected');

    // signed but inconsistent/malformed v2 payloads: genuine signature, still format-rejected
    const v1Payload: Record<string, unknown> = { v: 1, d: dev, n: 'محل', i: '2026-10-14', e: '2027-10-14', k: 2 };
    const signedBad: [string, Record<string, unknown>, string?][] = [
      ['v1 payload under LIC2', v1Payload],
      ['v2 payload under LIC1', v2, 'LIC1'],
      ['v=3', { ...v2, v: 3 }],
      ['d not a string', { ...v2, d: 123 }],
      ['n not a string', { ...v2, n: 123 }],
      ['i != localDate(t)', { ...v2, i: '2026-10-13' }],
      ['e != localDate(x)', { ...v2, e: '2027-10-15' }],
      ['i not a date', { ...v2, i: '14-10-2026' }],
      ['e not a date', { ...v2, e: '2027/10/14' }],
      ['x == t', { ...v2, x: issuedMs, e: '2026-10-14' }],
      ['x < t', { ...v2, x: issuedMs - 864e5, e: '2026-10-13' }],
      ['t not a number', { ...v2, t: String(issuedMs) }],
      ['x not a number', { ...v2, x: String(expiryMs) }],
      ['t missing', omit(v2, 't')],
      ['x missing', omit(v2, 'x')],
      ['nonce empty', { ...v2, nonce: '' }],
      ['nonce not a string', { ...v2, nonce: 123 }],
      ['nonce missing', omit(v2, 'nonce')],
      ['k == p', { ...v2, k: 2, p: 2 }],
      ['k < p', { ...v2, k: 2, p: 3 }],
      ['p negative', { ...v2, p: -1 }],
      ['k not an integer', { ...v2, k: 2.5 }],
      ['p not an integer', { ...v2, p: 0.5 }],
      ['k not a number', { ...v2, k: '2' }],
      ['p not a number', { ...v2, p: '1' }],
      ['k missing', omit(v2, 'k')],
      ['p missing', omit(v2, 'p')],
      ['p != k-1', { ...v2, k: 5, p: 1 }],
      ['nonce not 16 bytes', { ...v2, nonce: b64u(new Uint8Array(8)) }],
      ['nonce non-canonical', { ...v2, nonce: `${NONCE.slice(0, -1)}B` }],
      ['x not start of expiry day', { ...v2, x: expiryMs + 3600e3 }],
      ['e == i', { ...v2, e: '2026-10-14', x: startOfDay(2026, 10, 14) }],
      ['e not a real date', { ...v2, e: '2027-02-31', x: startOfDay(2027, 3, 3) }],
      ['d not canonical', { ...v2, d: dev.toLowerCase() }],
      ['n blank', { ...v2, n: '   ' }],
      ['extra field', { ...v2, z: 1 }],
      ['f without pl', { ...v2, f: ['sync'] }],
      ['hw without pl', { ...v2, hw: 'a'.repeat(64) }],
      ['fv without f', toolPayload({ fv: 2, f: undefined })],
      ['fv not 2', toolPayload({ fv: 3 })],
      ['f old internal name', toolPayload({ f: ['maintenance'] })],
      ['f duplicate', toolPayload({ f: ['sync', 'sync'] })],
      ['f non-canonical order', toolPayload({ f: ['reports', 'sync'] })],
      ['legacy f naming a newer feature', { ...v2, pl: 'term', f: ['inventory'] }],
      ['term with lifetime sentinel', toolPayload({ e: '9999-12-31' })],
      ['pre-plan with lifetime sentinel', { ...v2, e: '9999-12-31', x: startOfDay(9999, 12, 31) }],
      ['lifetime without sentinel', toolPayload({ pl: 'lifetime', e: '2027-10-14' })],
    ];
    for (const [label, payload, prefix] of signedBad) {
      assert.deepEqual(verifyLicenseText(await sign(payload, prefix), pub), { ok: false, reason: 'format' }, label);
    }
    // a signed-but-bad v2 code cannot activate either, and does not disturb the stored license
    const signedBadLic2 = await sign({ ...v2, e: '2099-01-01' });
    assert.throws(() => svcIn(dir).activate(signedBadLic2), /غير مكتمل/);
    assert.equal(svcIn(dir).status().state, 'active');
    t('signed LIC2 with inconsistent dates/times/nonce/k/p -> format-rejected, cannot activate');
  }


  // ---- fail-closed quarantine: license unusable, data/markers/maxK preserved, only two recoveries ----
  const guardRun = (svc: LicenseService, method: string, pathName: string) => {
    let err: { code?: string; status?: number } | null = null;
    licenseGuard(svc)({ method, path: pathName } as never, {} as never, (e?: never) => { err = (e ?? null) as never; });
    return err;
  };
  const svcCb = (dir: string, cb: { wipe: number; recover: number }) => new LicenseService({
    deviceId: dev, storage: new FileLicenseStorage(dir, seal as never), pub, now,
    onQuarantine: () => { cb.wipe++; }, onRecover: () => { cb.recover++; },
  });

  // marker deleted: license sealed away (not plain, not usable), surviving markers + shop data + backup untouched,
  // session-wipe hook fires, app is view-only (reads + backup + PIN unlock pass, writes refused), restart stays quarantined
  {
    const dir = activatedDir();
    fs.mkdirSync(path.join(dir, 'data', 'backups'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'data', 'shop.db'), 'SHOP-DATA');
    fs.writeFileSync(path.join(dir, 'data', 'backups', 'x.msbak'), 'BACKUP');
    const slot0Before = fs.readFileSync(slotFiles(dir)[0]!, 'utf8');
    const seenBefore = (JSON.parse(fs.readFileSync(path.join(dir, 'license.json'), 'utf8')) as { seen: unknown }).seen;
    fs.rmSync(slotFiles(dir)[1]!);
    const cb = { wipe: 0, recover: 0 };
    const svc = svcCb(dir, cb);
    assert.equal(svc.status().state, 'clock');
    assert.equal(svc.quarantined, true);
    assert.equal(cb.wipe, 1, 'session keys wiped on quarantine');
    const storage = new FileLicenseStorage(dir, seal as never);
    assert.equal(storage.readLicense(), null, 'license unusable');
    const licJson = fs.readFileSync(path.join(dir, 'license.json'), 'utf8');
    assert.ok(!licJson.includes(lic), 'quarantined license is sealed, never plain');
    assert.equal((JSON.parse(licJson) as { license?: unknown }).license, undefined);
    assert.equal(storage.readQuarantinedLicense(), lic);
    assert.equal(fs.readFileSync(slotFiles(dir)[0]!, 'utf8'), slot0Before, 'surviving sealed marker preserved byte-for-byte');
    assert.deepEqual((JSON.parse(licJson) as { seen: unknown }).seen, seenBefore, 'embedded marker preserved');
    assert.equal(fs.readFileSync(path.join(dir, 'data', 'shop.db'), 'utf8'), 'SHOP-DATA', 'shop data preserved');
    assert.equal(fs.readFileSync(path.join(dir, 'data', 'backups', 'x.msbak'), 'utf8'), 'BACKUP', 'backup preserved');
    assert.equal(guardRun(svc, 'GET', '/repairs'), null, 'view-only: reads pass');
    assert.equal(guardRun(svc, 'POST', '/repairs')?.status, 403, 'view-only: writes refused');
    assert.equal(guardRun(svc, 'POST', '/settings/backups'), null, 'view-only: backup still possible');
    assert.equal(guardRun(svc, 'POST', '/settings/pin/verify'), null, 'view-only: PIN unlock still possible');
    assert.equal(svcIn(dir).quarantined, true, 'quarantine is sticky across restart');
    // refused codes (other device / expired) leave quarantine + markers exactly as found
    const other = await issue({ d: makeDeviceId('someone-else'), e: '2027-10-14' });
    assert.throws(() => svc.activate(other), /جهاز آخر/);
    const expiredCode = await issue({ i: '2026-09-01', e: '2026-10-01' });
    assert.throws(() => svc.activate(expiredCode), /منتهي/);
    assert.equal(svc.quarantined, true);
    assert.equal(storage.readLicense(), null);
    assert.equal(storage.readQuarantinedLicense(), lic);
    assert.equal(fs.readFileSync(slotFiles(dir)[0]!, 'utf8'), slot0Before, 'markers still preserved after refused codes');
    // valid unexpired code at a sane clock is a recovery
    assert.equal(svc.activate(lic).state, 'active');
    assert.equal(cb.recover, 1);
    assert.equal(storage.readLicense(), lic);
    assert.equal(storage.readQuarantinedLicense(), null);
    assert.ok(storage.readMarkers().every((x) => x.state === 'ok'), 'markers re-sealed on recovery');
    assert.equal(svcIn(dir).status().state, 'active');
    t('quarantine: license sealed/unusable, markers+data+backup preserved, view-only, code recovery');
  }

  // tampering WHILE running is caught at the guard path (marker re-evaluation), sessions wiped;
  // a license edited back into usable storage by hand is wiped again — only code/trusted recovery restores it
  {
    const dir = activatedDir();
    const cb = { wipe: 0, recover: 0 };
    const svc = svcCb(dir, cb);
    assert.equal(svc.status().state, 'active');
    assert.equal(guardRun(svc, 'POST', '/repairs'), null);
    fs.rmSync(slotFiles(dir)[0]!);                                   // tamper mid-run
    assert.equal(guardRun(svc, 'POST', '/repairs')?.status, 403, 'guard catches mid-run tamper');
    assert.equal(svc.quarantined, true);
    assert.equal(cb.wipe, 1, 'live session keys wiped');
    const storage = new FileLicenseStorage(dir, seal as never);
    assert.equal(storage.readLicense(), null);
    assert.equal(guardRun(svc, 'GET', '/repairs'), null, 'still view-only');
    editEmbedded(dir, (o) => { o.license = lic; });                  // manual restore attempt
    assert.equal(guardRun(svc, 'GET', '/repairs'), null);
    assert.equal(storage.readLicense(), null, 'hand-restored license wiped again');
    assert.equal(cb.wipe, 2, 'sessions wiped again');
    assert.equal(svc.status().state, 'clock');
    assert.equal(await svc.recoverClock(async () => clock + 60e3), true, 'trusted agreement restores it properly');
    assert.equal(svc.status().state, 'active');
    assert.equal(storage.readLicense(), lic);
    t('mid-run tamper caught at guard, hand-restore re-wiped, trusted recovery');
  }

  // every marker deleted: maxK survives in the quarantined license, so an older code still cannot recover it
  {
    const dir = freshDir();
    clock = T0;
    const k1 = await issue({ e: '2027-10-14', k: 1 });
    const k2 = await issue({ e: '2028-10-14', k: 2 });
    assert.equal(svcIn(dir).activate(k2).state, 'active');
    for (const f of slotFiles(dir)) fs.rmSync(f);
    editEmbedded(dir, (o) => { delete o.seen; });
    const svc = svcIn(dir);
    assert.equal(svc.quarantined, true);
    assert.equal(svc.status().activations, 2, 'maxK preserved');
    assert.throws(() => svc.activate(k1), /أقدم من آخر كود/);
    assert.equal(svc.activate(k2).state, 'active');
    clock = T0 + 3600e3;
    t('all markers deleted: maxK preserved via quarantine, older code refused');
  }

  // license deleted alone (markers intact) and quarantine copy deleted too: still view-only, code recovers
  {
    const dir = activatedDir();
    editEmbedded(dir, (o) => { delete o.license; });
    const svc = svcIn(dir);
    assert.equal(svc.status().state, 'clock');
    assert.match(svc.status().message, /العرض فقط/);
    assert.equal(svc.quarantined, true);
    assert.equal(await svc.recoverClock(async () => clock), false, 'nothing held to restore');
    assert.equal(svc.activate(lic).state, 'active');

    const dir2 = activatedDir();
    fs.rmSync(slotFiles(dir2)[1]!);
    assert.equal(svcIn(dir2).quarantined, true);
    editEmbedded(dir2, (o) => { delete o.quarantined; });            // attacker deletes the quarantine copy too
    const svc2 = svcIn(dir2);
    assert.equal(svc2.status().state, 'clock', 'surviving markers keep it view-only');
    assert.equal(svc2.quarantined, true);
    assert.equal(svc2.activate(lic).state, 'active');
    t('license/quarantine deleted: markers keep view-only, valid code recovers');
  }

  // other-device license swapped in: quarantined, trusted time cannot restore it, genuine code recovers
  {
    const dir = activatedDir();
    const swappedIn = await issue({ d: makeDeviceId('someone-else'), e: '2028-10-14', k: 9 });
    editEmbedded(dir, (o) => { o.license = swappedIn; });
    const svc = svcIn(dir);
    assert.equal(svc.status().state, 'clock');
    assert.equal(svc.quarantined, true);
    assert.equal(await svc.recoverClock(async () => clock), false);
    assert.equal(svc.activate(lic).state, 'active', 'maxK was not poisoned by the swapped-in k=9');
    t('other-device swap quarantined, maxK not poisoned, genuine code recovers');
  }

  // expired license + tamper: trusted agreement does not restore an expired code; a renewal code does
  {
    const dir = activatedDir();
    clock = new Date(2027, 9, 20).getTime();                          // after lic expiry
    fs.rmSync(slotFiles(dir)[1]!);
    const svc = svcIn(dir);
    assert.equal(svc.status().state, 'clock');
    assert.equal(svc.quarantined, true);
    assert.equal(await svc.recoverClock(async () => clock), false, 'expired quarantined code is not restored');
    assert.equal(svc.activate(await issue({ e: '2028-10-14', k: 2 })).state, 'active', 'renewal recovers');
    clock = T0 + 3600e3;
    t('expired+tamper: trusted restore refused, renewal code recovers');
  }

  // memory storage: same quarantine rules, markers intact, trusted restore
  {
    clock = T0;
    const storage = new MemoryLicenseStorage();
    const cb = { wipe: 0, recover: 0 };
    const svc = new LicenseService({
      deviceId: dev, storage, pub, now,
      onQuarantine: () => { cb.wipe++; }, onRecover: () => { cb.recover++; },
    });
    assert.equal(svc.activate(lic).state, 'active');
    const markerBefore = storage.slots[0];
    storage.slots[1] = { state: 'invalid' };                          // tamper mid-run
    assert.equal(guardRun(svc, 'POST', '/repairs')?.status, 403);
    assert.equal(svc.quarantined, true);
    assert.equal(cb.wipe, 1);
    assert.equal(storage.license, null);
    assert.equal(storage.quarantined, lic);
    assert.deepEqual(storage.slots[0], markerBefore, 'surviving marker intact');
    assert.equal(await svc.recoverClock(async () => clock), true);
    assert.equal(svc.status().state, 'active');
    assert.equal(storage.license, lic);
    assert.equal(storage.quarantined, null);
    assert.equal(cb.recover, 1);
    clock = T0 + 3600e3;
    t('memory storage quarantine + trusted restore');
  }


  // ---- lifetime + hardware fingerprint: reinstall-tolerant, hardware-change strict, term compat ----
  {
    clock = T0;
    const baseHw: HardwareComponents = {
      boardManufacturer: 'ASUSTeK COMPUTER INC.', boardProduct: 'PRIME B660M-A', boardSerial: 'MB7K2X9Q41P8',
      cpus: ['GenuineIntel|Intel(R) Core(TM) i5-12400F|BFEBFBFF000906EA'],
      chassisSerial: 'CASE88ZX1234',
      disks: ['Samsung SSD 980 500GB|S64DNF0R123456A'],
    };
    const hw = hardwareFingerprint(baseHw);
    assert.ok(hw && /^[0-9a-f]{64}$/.test(hw));
    // same hardware, cosmetic string differences (case/spacing/serial padding) -> same fingerprint (Windows reinstall)
    assert.equal(hardwareFingerprint({
      ...baseHw, boardManufacturer: ' asustek  computer inc. ', boardSerial: ' mb7k2x9q41p8 ',
      disks: ['SAMSUNG SSD 980 500GB| s64dnf0r123456a '],
    }), hw);
    // placeholder chassis serials are ignored, whichever placeholder the firmware reports
    const noChassis = hardwareFingerprint({ ...baseHw, chassisSerial: 'To be filled by O.E.M.' });
    assert.ok(noChassis);
    assert.equal(hardwareFingerprint({ ...baseHw, chassisSerial: 'Default string' }), noChassis);
    assert.equal(hardwareFingerprint({ ...baseHw, chassisSerial: null }), noChassis);
    // every named component change changes the fingerprint: disk, case, motherboard, CPU
    const hwDisk = hardwareFingerprint({ ...baseHw, disks: ['WD Blue SN570 500GB|WDX123456789'] });
    const hwCase = hardwareFingerprint({ ...baseHw, chassisSerial: 'CASE99AA7777' });
    const hwBoard = hardwareFingerprint({ ...baseHw, boardSerial: 'MB1A2B3C4D5E' });
    const hwCpu = hardwareFingerprint({ ...baseHw, cpus: ['GenuineIntel|Intel(R) Core(TM) i7-12700F|BFEBFBFF000906A9'] });
    for (const changed of [hwDisk, hwCase, hwBoard, hwCpu]) assert.ok(changed && changed !== hw);
    // missing/placeholder strong serials -> no fingerprint at all (fail closed, never a shared placeholder hash)
    assert.equal(hardwareFingerprint({ ...baseHw, boardSerial: 'To be filled by O.E.M.' }), null);
    assert.equal(hardwareFingerprint({ ...baseHw, boardSerial: '1234567890' }), null);
    assert.equal(hardwareFingerprint({ ...baseHw, disks: ['Samsung SSD 980 500GB|000000000000'] }), null);
    assert.equal(hardwareFingerprint({ ...baseHw, disks: [] }), null);
    assert.equal(hardwareFingerprint({ ...baseHw, cpus: [] }), null);
    // CIM JSON parse: singletons collapse, arrays stay arrays
    const cim = componentsFromCim({
      board: { Manufacturer: baseHw.boardManufacturer, Product: baseHw.boardProduct, SerialNumber: baseHw.boardSerial },
      cpu: baseHw.cpus[0], chassis: baseHw.chassisSerial, disks: baseHw.disks,
    });
    assert.equal(hardwareFingerprint(cim), hw);
    t('hardware fingerprint: board+CPU+boot-disk+chassis, placeholders fail closed');

    // plan codes without f (every feature open); lifetime gets the sentinel
    // expiry from toolPayload, term a real expiry; {} is the pre-plan legacy set
    const signV2 = async (extra: Record<string, unknown>) => {
      if (Object.keys(extra).length === 0) {
        return signTool({ v: 2, d: dev, n: 'محل', i: '2026-10-14', e: '2027-10-14', k: 2, t: T0, x: startOfDay(2027, 10, 14), nonce: NONCE, p: 1 });
      }
      const payload = toolPayload(extra);
      if (!('f' in extra)) { delete payload.f; delete payload.fv; }
      return signTool(payload);
    };
    const life = await signV2({ pl: 'lifetime', hw });
    const termHw = await signV2({ pl: 'term', hw });
    const dev2 = makeDeviceId('reinstalled-windows');        // new MachineGuid after reinstall, same hardware
    const svcHw = (storage: MemoryLicenseStorage, deviceId: string, hardwareId: string | null) =>
      new LicenseService({ deviceId, hardwareId, storage, pub, now });

    // lifetime activates on its hardware, never expires, still clock-bound
    {
      const storage = new MemoryLicenseStorage();
      const svc = svcHw(storage, dev, hw);
      const s = svc.activate(life);
      assert.equal(s.state, 'active');
      assert.equal(s.plan, 'lifetime');
      assert.equal(s.expiresAt, null);
      assert.equal(s.daysLeft, null);
      assert.match(s.message, /مدى الحياة/);
      clock = new Date(2035, 0, 1).getTime();
      assert.equal(svc.status().state, 'active', 'lifetime does not expire');
      clock = T0 - 9 * 864e5;
      assert.equal(svc.status().state, 'clock', 'lifetime is still clock-bound');
      clock = T0;
      assert.equal(svcHw(storage, dev, hw).status().state, 'active', 'survives restart');
    }
    // Windows reinstall: new device code, same hardware -> lifetime and hw-term both activate; stored license still matches
    {
      assert.equal(svcHw(new MemoryLicenseStorage(), dev2, hw).activate(life).state, 'active', 'lifetime survives reinstall');
      assert.equal(svcHw(new MemoryLicenseStorage(), dev2, hw).activate(termHw).state, 'active', 'term+hw survives reinstall');
      const storage = new MemoryLicenseStorage();
      svcHw(storage, dev, hw).activate(life);
      assert.equal(svcHw(storage, dev2, hw).status().state, 'active', 'stored lifetime matches after reinstall');
    }
    // transfer / hardware change / unreadable hardware: lifetime refused, must resubscribe
    for (const [label, deviceId, hardwareId] of [
      ['another PC', dev2, hwDisk], ['disk change, cloned Windows', dev, hwDisk],
      ['case change', dev, hwCase], ['motherboard change', dev, hwBoard], ['CPU change', dev, hwCpu],
    ] as const) {
      assert.throws(() => svcHw(new MemoryLicenseStorage(), deviceId, hardwareId).activate(life), /اشتراك جديد/, label);
    }
    assert.throws(() => svcHw(new MemoryLicenseStorage(), dev, null).activate(life), /تعذّر التحقق من مكوّنات/, 'serials missing');
    // stored lifetime, then the disk changes: quarantined view-only, same code cannot recover, new subscription can
    {
      const dir = freshDir();
      const mk = (hardwareId: string | null) => new LicenseService({
        deviceId: dev, hardwareId, storage: new FileLicenseStorage(dir, seal as never), pub, now,
      });
      assert.equal(mk(hw).activate(life).state, 'active');
      const changed = mk(hwDisk);
      assert.equal(changed.status().state, 'clock');
      assert.match(changed.status().message, /تغيّرت مكوّنات/);
      assert.match(changed.status().message, /اشتراك جديد/);
      assert.equal(changed.quarantined, true);
      assert.equal(new FileLicenseStorage(dir, seal as never).readLicense(), null, 'lifetime wiped from usable storage');
      assert.equal(guardRun(changed, 'GET', '/repairs'), null, 'view-only reads');
      assert.equal(guardRun(changed, 'POST', '/repairs')?.status, 403, 'view-only writes refused');
      assert.throws(() => changed.activate(life), /اشتراك جديد/);
      assert.equal(await changed.recoverClock(async () => clock), false, 'trusted time cannot restore changed hardware');
      const renewed = await signV2({ pl: 'lifetime', hw: hwDisk, k: 3, p: 2, nonce: NONCE2 });
      assert.equal(changed.activate(renewed).state, 'active', 'new subscription for the new hardware recovers');
    }
    // term compat: old d-only code, v2 without pl/hw, and term+hw on changed hardware with the same Windows install
    {
      assert.equal(svcHw(new MemoryLicenseStorage(), dev, null).activate(lic).state, 'active', 'legacy v1 d-only still works');
      assert.throws(() => svcHw(new MemoryLicenseStorage(), dev2, hw).activate(lic), /جهاز آخر/, 'legacy v1 does not survive reinstall');
      const plainV2 = await signV2({});
      assert.equal(svcHw(new MemoryLicenseStorage(), dev, null).activate(plainV2).state, 'active', 'v2 without pl/hw still works');
      assert.equal(svcHw(new MemoryLicenseStorage(), dev, hwDisk).activate(termHw).state, 'active', 'term accepts old d match OR hw match');
      assert.throws(() => svcHw(new MemoryLicenseStorage(), dev2, hwDisk).activate(termHw), /جهاز آخر/, 'term with neither d nor hw match refused');
    }
    // payload format + tampering pl/hw
    {
      // lifetime without hw (tool issues it only after a warning): sentinel
      // expiry, binds to the device code alone, refused on another device code
      const lifeNoHw = await signV2({ pl: 'lifetime' });
      const lifeNoHwPayload = JSON.parse(Buffer.from(lifeNoHw.split('.')[1]!, 'base64url').toString()) as Record<string, unknown>;
      assert.equal(lifeNoHwPayload.e, '9999-12-31');
      assert.equal(lifeNoHwPayload.x, startOfDay(9999, 12, 31));
      assert.equal(svcHw(new MemoryLicenseStorage(), dev, null).activate(lifeNoHw).state, 'active', 'lifetime no-hw binds d');
      assert.throws(() => svcHw(new MemoryLicenseStorage(), dev2, hw).activate(lifeNoHw), /اشتراك جديد/, 'lifetime no-hw on other device');
      assert.deepEqual(verifyLicenseText(await signV2({ pl: 'forever', hw }), pub), { ok: false, reason: 'format' }, 'bad pl');
      assert.deepEqual(verifyLicenseText(await signV2({ pl: 'term', hw: 'xyz' }), pub), { ok: false, reason: 'format' }, 'bad hw');
      const [, seg, sig] = life.split('.') as [string, string, string];
      const payload = JSON.parse(Buffer.from(seg, 'base64url').toString()) as Record<string, unknown>;
      for (const forged of [
        { ...payload, pl: 'term' }, { ...payload, hw: hwDisk },
        Object.fromEntries(Object.entries(payload).filter(([k]) => k !== 'hw')),
        Object.fromEntries(Object.entries(payload).filter(([k]) => k !== 'pl')),
      ]) {
        const text = `LIC2.${b64u(new TextEncoder().encode(JSON.stringify(forged)))}.${sig}`;
        assert.deepEqual(verifyLicenseText(text, pub), { ok: false, reason: 'signature' }, 'tampered pl/hw');
      }
      // lifetime without the sentinel (or term with it) is format-rejected even signed
      const lifePast = await signV2({
        pl: 'lifetime', hw, i: '2025-10-14', e: '2026-10-01',
        t: new Date(2025, 9, 14, 10).getTime(), x: startOfDay(2026, 10, 1),
      });
      assert.deepEqual(verifyLicenseText(lifePast, pub), { ok: false, reason: 'format' }, 'lifetime non-sentinel');
      assert.deepEqual(verifyLicenseText(await signV2({ pl: 'term', hw, e: '9999-12-31' }), pub),
        { ok: false, reason: 'format' }, 'term sentinel');
      // maxK still binds across plans
      const storage = new MemoryLicenseStorage();
      const svc = svcHw(storage, dev, hw);
      svc.activate(life);
      assert.throws(() => svc.activate(lic), /أقدم من آخر كود/);
    }
    t('lifetime: reinstall ok, disk/case/mobo/CPU change or transfer -> resubscribe; term compat kept');
  }

  // ---- feature gating: no-f = all 11, legacy f (no fv) gates only 3, f+fv:2 exact ----
  {
    clock = T0;
    // signF(extra): final-spec payload via toolPayload; f without fv in extra
    // drops fv (legacy gated code), no f at all drops f+fv (plan code).
    const signF = async (extra: Record<string, unknown>) => {
      const payload = toolPayload(extra);
      if (!('f' in extra)) { delete payload.f; delete payload.fv; }
      else if (!('fv' in extra)) delete payload.fv;
      return signTool(payload);
    };
    const svcWith = (code: string) => {
      const svc = new LicenseService({ deviceId: dev, storage: new MemoryLicenseStorage(), pub, now });
      svc.activate(code);
      return svc;
    };
    const locked = (svc: LicenseService, method: string, pathName: string) =>
      (guardRun(svc, method, pathName) as { code?: string } | null)?.code === 'FEATURE_LOCKED';
    // legacy v1 and v2-without-f include all 11 entitlements
    for (const code of [lic, await signF({})]) {
      const svc = svcWith(code);
      assert.deepEqual(svc.status().features, [...ALL_FEATURES]);
      assert.ok(svc.hasFeature('sync') && svc.hasFeature('backup') && svc.hasFeature('whatsapp') && svc.hasFeature('export'));
      assert.ok(svc.hasGate('maintenance') && svc.hasGate('staff') && svc.hasGate('profits'));
      assert.equal(guardRun(svc, 'GET', '/sync'), null);
      assert.equal(guardRun(svc, 'POST', '/settings/backups'), null);
    }
    // legacy f=['reports'] (no fv): only sync/reports/shortages were gated then,
    // so sync+shortages lock and the eight newer entitlements stay open
    {
      const svc = svcWith(await signF({ f: ['reports'] }));
      assert.deepEqual(svc.status().features,
        ['reports', 'inventory', 'customers', 'suppliers', 'repairs', 'treasury', 'backup', 'whatsapp', 'export']);
      assert.equal(guardRun(svc, 'GET', '/reports/summary'), null);
      for (const [method, pathName] of [['GET', '/sync'], ['POST', '/sync/run'], ['GET', '/inventory/alerts']] as const) {
        const err = guardRun(svc, method, pathName) as { code?: string; status?: number; message?: string } | null;
        assert.equal(err?.code, 'FEATURE_LOCKED', `${method} ${pathName}`);
        assert.equal(err?.status, 403);
        assert.match(err?.message ?? '', /رقِّ اشتراكك/);
      }
      assert.equal(guardRun(svc, 'GET', '/inventory/items'), null, 'legacy f: inventory stays open');
      assert.equal(guardRun(svc, 'POST', '/repairs'), null, 'legacy f: repairs stays open');
      assert.equal(guardRun(svc, 'POST', '/settings/backups'), null, 'legacy f: backup stays open');
      assert.ok(svc.hasGate('staff') && svc.hasGate('profits'), 'legacy f: staff/profits open via repairs/reports');
    }
    // current f=['reports']+fv:2 is exact: everything else locks, profits opens with reports
    {
      const svc = svcWith(await signF({ f: ['reports'], fv: 2 }));
      assert.deepEqual(svc.status().features, ['reports']);
      assert.equal(guardRun(svc, 'GET', '/reports/forecast'), null);
      assert.equal(guardRun(svc, 'POST', '/treasury/profits/withdraw'), null, 'profits gate opens with reports');
      for (const [method, pathName] of [['GET', '/sync'], ['GET', '/inventory/items'], ['POST', '/repairs'],
        ['GET', '/settings/staff'], ['POST', '/settings/backups'], ['POST', '/settings/cloud-backup/run']] as const) {
        assert.ok(locked(svc, method, pathName), `fv2 reports-only locks ${pathName}`);
      }
      assert.equal(guardRun(svc, 'GET', '/dashboard'), null, 'home figures stay');
      assert.equal(guardRun(svc, 'GET', '/settings'), null, 'settings stay');
      assert.equal(guardRun(svc, 'GET', '/settings/cloud-backup'), null, 'Google link status stays (shared with sync)');
      assert.equal(guardRun(svc, 'DELETE', '/settings/cloud-backup/connect'), null, 'unlink always works');
    }
    // f=[] legacy locks only the old three; f=[]+fv:2 includes none; legacy all-three = all 11
    {
      const legacyNone = svcWith(await signF({ f: [] }));
      assert.deepEqual(legacyNone.status().features,
        ['inventory', 'customers', 'suppliers', 'repairs', 'treasury', 'backup', 'whatsapp', 'export']);
      assert.ok(locked(legacyNone, 'GET', '/reports/summary'));
      assert.equal(guardRun(legacyNone, 'POST', '/repairs'), null);
      const none = svcWith(await signF({ f: [], fv: 2 }));
      assert.deepEqual(none.status().features, []);
      assert.ok(locked(none, 'GET', '/reports/summary') && locked(none, 'POST', '/repairs'));
      const all = svcWith(await signF({ f: ['sync', 'reports', 'shortages'] }));
      assert.deepEqual(all.status().features, [...ALL_FEATURES]);
    }
    // expired: included reports readable, excluded stay locked; backup only when entitled
    {
      const svc = svcWith(await signF({ f: ['reports'], fv: 2 }));
      clock = new Date(2027, 9, 20).getTime();
      assert.equal(svc.status().state, 'expired');
      assert.equal(guardRun(svc, 'GET', '/reports/summary'), null);
      assert.ok(locked(svc, 'GET', '/sync'), 'excluded sync stays locked when expired');
      assert.ok(locked(svc, 'POST', '/settings/backups'), 'backup not entitled: locked even when expired');
      clock = T0;
      const entitled = svcWith(await signF({ f: ['reports', 'backup'], fv: 2 }));
      clock = new Date(2027, 9, 20).getTime();
      assert.equal(entitled.status().state, 'expired');
      assert.equal(guardRun(entitled, 'POST', '/settings/backups'), null, 'backup entitled: still possible when expired');
      clock = T0;
    }
    // tampering f/fv: editing/adding/removing breaks the signature; a stored forgery quarantines
    {
      const code = await signF({ f: ['reports'], fv: 2 });
      const [, seg, sig] = code.split('.') as [string, string, string];
      const payload = JSON.parse(Buffer.from(seg, 'base64url').toString()) as Record<string, unknown>;
      for (const forged of [
        { ...payload, f: [...ALL_FEATURES] },
        { ...payload, f: ['sync'] },
        Object.fromEntries(Object.entries(payload).filter(([k]) => k !== 'f')),
        Object.fromEntries(Object.entries(payload).filter(([k]) => k !== 'fv')),
      ]) {
        const text = `LIC2.${b64u(new TextEncoder().encode(JSON.stringify(forged)))}.${sig}`;
        assert.deepEqual(verifyLicenseText(text, pub), { ok: false, reason: 'signature' }, 'tampered f/fv');
      }
      const storage = new MemoryLicenseStorage();
      const svc = new LicenseService({ deviceId: dev, storage, pub, now });
      svc.activate(code);
      const forgedSeg = b64u(new TextEncoder().encode(JSON.stringify({ ...payload, f: [...ALL_FEATURES] })));
      storage.license = `LIC2.${forgedSeg}.${sig}`;               // hand-edited stored license
      const after = new LicenseService({ deviceId: dev, storage, pub, now });
      assert.equal(after.quarantined, true, 'edited f quarantines');
      assert.equal(after.hasFeature('sync'), false);
      assert.deepEqual(after.status().features, []);
      // signed but malformed f/fv is format-rejected
      for (const extra of [{ f: ['sync', 'sync'], fv: 2 }, { f: ['gold'], fv: 2 }, { f: ['maintenance'], fv: 2 },
        { f: 'sync', fv: 2 }, { f: [1], fv: 2 }, { f: ['reports', 'sync'], fv: 2 }, { f: ['inventory'] }, { f: ['sync'], fv: 3 }]) {
        assert.deepEqual(verifyLicenseText(await signF(extra), pub), { ok: false, reason: 'format' }, `bad ${JSON.stringify(extra)}`);
      }
    }
    // sync service itself refuses to exchange/restore/pair without the feature (background paths included)
    {
      const lockedSync = new SyncService({ db: null as never, device: 'pc', peer: 'android', syncAllowed: () => false });
      assert.deepEqual(await lockedSync.run(), { sent: 0, acknowledged: 0, received: 0, updated: 0, questions: 0, pending: 0, conflicts: 0, notices: 0, skipped: [] });
      lockedSync.startAutoRun(20);
      assert.equal(lockedSync.autoRunning(), false);
      assert.equal(await lockedSync.ensureSession(true), false);
      await assert.rejects(lockedSync.startPairing(), (e: { code?: string }) => e.code === 'FEATURE_LOCKED');
      await assert.rejects(lockedSync.recover('12345678'), (e: { code?: string }) => e.code === 'FEATURE_LOCKED');
    }
    t('feature gating: no-f=all 11, legacy f gates 3, f+fv:2 exact, tampered f quarantines');
  }

  // ---- entitlements matrix: 11 tool entitlements, internal gates mapped, promo subset ----
  {
    clock = T0;
    const ALL = ALL_FEATURES;   // sync,reports,shortages,inventory,customers,suppliers,repairs,treasury,backup,whatsapp,export
    // one representative backend route per entitlement that has one
    // (whatsapp/export are enforced at the Electron IPC handlers, no API route)
    const ROUTE: Partial<Record<(typeof ALL)[number], [string, string]>> = {
      sync: ['GET', '/sync'],
      reports: ['GET', '/reports/forecast'],
      shortages: ['GET', '/inventory/alerts'],
      inventory: ['GET', '/inventory/items'],
      customers: ['GET', '/customers/summary'],
      suppliers: ['GET', '/suppliers'],
      repairs: ['POST', '/repairs'],
      treasury: ['POST', '/treasury/capital/deposit'],
      backup: ['POST', '/settings/backups'],
    };
    // internal gates and the entitlement that opens each (decided mapping)
    const GATES: [LicenseGateName, (typeof ALL)[number]][] = [
      ['maintenance', 'repairs'], ['staff', 'repairs'], ['profits', 'reports'],
      ['inventory', 'inventory'], ['customers', 'customers'], ['suppliers', 'suppliers'],
      ['treasury', 'treasury'], ['reports', 'reports'], ['shortages', 'shortages'],
      ['sync', 'sync'], ['backup', 'backup'], ['whatsapp', 'whatsapp'], ['export', 'export'],
    ];
    const activeStatus = {
      state: 'active', message: '', deviceId: dev, hardwareId: null, plan: 'term', features: [],
      owner: null, expiresAt: null, daysLeft: null, activations: 1,
    } as never;
    const guardFor = (features: readonly (typeof ALL)[number][]) => {
      const svc = {
        status: () => activeStatus,
        hasFeature: (f: (typeof ALL)[number]) => features.includes(f),
        hasGate: (g: LicenseGateName) => gateOpen(features, g),
      };
      return (method: string, pathName: string) => {
        let err: { code?: string } | null = null;
        licenseGuard(svc as never)({ method, path: pathName } as never, {} as never, (e?: never) => { err = (e ?? null) as never; });
        return err;
      };
    };
    // exhaustive guard logic: all 2^11 entitlement combinations — each routed
    // entitlement opens iff it is in the set, every internal gate follows its
    // mapped entitlement, and home/settings/PIN/license never lock
    for (let mask = 0; mask < (1 << ALL.length); mask++) {
      const features = ALL.filter((_, i) => (mask & (1 << i)) !== 0);
      const run = guardFor(features);
      for (const feature of ALL) {
        const route = ROUTE[feature];
        if (route) {
          const err = run(route[0], route[1]);
          if (features.includes(feature)) assert.equal(err, null, `${features} should open ${feature}`);
          else assert.equal(err?.code, 'FEATURE_LOCKED', `${features} should lock ${feature}`);
        }
      }
      for (const [gate, entitlement] of GATES) {
        assert.equal(gateOpen(features, gate), features.includes(entitlement), `${features} gate ${gate}`);
      }
      // mapped gates at the guard: staff follows repairs, profits follows reports
      assert.equal(run('GET', '/settings/staff') === null, features.includes('repairs'), `${features} staff route`);
      assert.equal(run('POST', '/treasury/profits/withdraw') === null, features.includes('reports'), `${features} profits route`);
      for (const [method, pathName] of [['GET', '/dashboard'], ['GET', '/settings'], ['POST', '/settings/pin/verify'], ['GET', '/license/status']] as const) {
        assert.equal(run(method, pathName), null, `${features} must never lock ${pathName}`);
      }
    }
    t('entitlements matrix: all 2048 combinations, gates mapped, core/settings always open');

    // shared picker endpoints follow the consuming gate, so locking one section breaks no other workflow
    {
      const repairsOnly = guardFor(['repairs']);
      assert.equal(repairsOnly('GET', '/customers'), null, 'maintenance customer picker');
      assert.equal(repairsOnly('PATCH', '/customers/7'), null, 'maintenance phone update');
      assert.equal(repairsOnly('GET', '/inventory/items/search'), null, 'maintenance part picker');
      assert.equal(repairsOnly('GET', '/inventory/categories'), null);
      assert.equal(repairsOnly('GET', '/settings/staff'), null, 'staff included when repairs open');
      assert.equal(repairsOnly('GET', '/customers/summary')?.code, 'FEATURE_LOCKED');
      assert.equal(repairsOnly('GET', '/inventory/items')?.code, 'FEATURE_LOCKED');
      const suppliersOnly = guardFor(['suppliers']);
      assert.equal(suppliersOnly('GET', '/inventory/items/search'), null, 'supplier invoice part picker');
      assert.equal(suppliersOnly('GET', '/inventory/items/3'), null, 'supplier invoice item fetch');
      assert.equal(suppliersOnly('GET', '/inventory/alerts')?.code, 'FEATURE_LOCKED', 'shortages stays its own entitlement');
      const reportsOnly = guardFor(['reports']);
      assert.equal(reportsOnly('GET', '/reports/summary'), null);
      assert.equal(reportsOnly('POST', '/treasury/profits/withdraw'), null, 'profits included when reports open');
      assert.equal(reportsOnly('GET', '/treasury/summary'), null);
      assert.equal(reportsOnly('POST', '/treasury/capital/deposit')?.code, 'FEATURE_LOCKED', 'drawer itself stays treasury');
      const treasuryOnly = guardFor(['treasury']);
      assert.equal(treasuryOnly('GET', '/reports/capital-facts'), null, 'capital facts follow the drawer');
      assert.equal(treasuryOnly('GET', '/treasury/summary'), null);
      assert.equal(treasuryOnly('POST', '/treasury/profits/withdraw')?.code, 'FEATURE_LOCKED', 'profits needs reports, not treasury');
    }
    t('shared endpoints follow the consuming gate (locking one breaks none)');

    // free limited promo (tool preset) through a real signed license:
    // f=[inventory,customers,repairs]+fv:2 exact, staff rides with repairs,
    // backup/whatsapp/export/sync/reports locked, home/settings stay
    {
      const promo = await signTool(toolPayload({ f: ['inventory', 'customers', 'repairs'] }));
      const svc = new LicenseService({ deviceId: dev, storage: new MemoryLicenseStorage(), pub, now });
      assert.equal(svc.activate(promo).state, 'active');
      assert.deepEqual(svc.status().features, ['inventory', 'customers', 'repairs']);
      for (const feature of ALL) {
        const route = ROUTE[feature];
        if (!route) continue;
        const err = guardRun(svc, route[0], route[1]) as { code?: string } | null;
        if (svc.status().features.includes(feature)) assert.equal(err, null, `promo opens ${feature}`);
        else assert.equal(err?.code, 'FEATURE_LOCKED', `promo locks ${feature}`);
      }
      assert.equal(guardRun(svc, 'GET', '/settings/staff'), null, 'promo staff open via repairs');
      assert.equal((guardRun(svc, 'POST', '/treasury/profits/withdraw') as { code?: string } | null)?.code,
        'FEATURE_LOCKED', 'promo profits locked (no reports)');
      assert.equal(svc.hasFeature('whatsapp'), false);
      assert.equal(svc.hasFeature('export'), false);
      assert.equal(guardRun(svc, 'GET', '/dashboard'), null, 'promo home stays');
      assert.equal(guardRun(svc, 'GET', '/settings'), null, 'promo settings stay');
    }
    t('free promo subset: inventory+customers+repairs exact (staff rides along), backup/whatsapp/export locked');
  }

  // ---- PIN lockout persists across restart and escalates ----
  const fakeSettings = () => {
    const map = new Map<string, string>();
    return { map, get: (k: string) => map.get(k), set: (k: string, v: string) => { map.set(k, v); } };
  };
  {
    const settings = fakeSettings();
    const pin = new PinService(settings as never);
    pin.set('1234');
    for (let i = 0; i < 5; i++) assert.throws(() => pin.verify('9999'), /غير صحيح/);
    assert.throws(() => pin.verify('1234'), (e: { status?: number }) => e.status === 429);
    const restarted = new PinService(settings as never);          // app restart: same settings, new service
    assert.throws(() => restarted.verify('1234'), (e: { status?: number }) => e.status === 429);
    const blockedFor = () => Number(settings.map.get('pin_blocked_until')) - Date.now();
    assert.ok(blockedFor() > 20_000 && blockedFor() <= 30_000, `first lockout ~30s, got ${blockedFor()}`);
    for (const [label, min, max] of [['2m', 100_000, 120_000], ['10m', 500_000, 600_000], ['10m cap', 500_000, 600_000]] as const) {
      settings.map.set('pin_blocked_until', '0');                  // wait expired
      for (let i = 0; i < 5; i++) assert.throws(() => restarted.verify('9999'));
      assert.ok(blockedFor() > min && blockedFor() <= max, `${label} lockout, got ${blockedFor()}`);
    }
    settings.map.set('pin_blocked_until', '0');
    assert.deepEqual(restarted.verify('1234'), { ok: true });      // success resets escalation
    for (let i = 0; i < 5; i++) assert.throws(() => restarted.verify('9999'));
    assert.ok(blockedFor() <= 30_000, 'escalation reset after success');
    t('manager PIN lockout persists across restart, escalates 30s/2m/10m cap');
  }

  // technician lockout persists across restart too
  {
    const settings = fakeSettings();
    const row = { id: 7, name: 'فني', pin_hash: '', active: 1, created_at: '' };
    const { seal: sealPin } = await import('../backend/src/modules/settings/pin.service');
    row.pin_hash = sealPin('4321');
    const db = {
      prepare: (sql: string) => ({
        get: () => (sql.includes('FROM technicians') ? row : undefined),
        all: () => [],
        run: () => ({}),
      }),
    };
    const staff = () => new StaffService(db as never, settings as never, new PinService(settings as never));
    for (let i = 0; i < 5; i++) assert.throws(() => staff().login(7, '0000'), /غير صحيح/);
    assert.throws(() => staff().login(7, '4321'), (e: { status?: number }) => e.status === 429);
    assert.ok(Number(settings.map.get('pin_tech_7_blocked_until')) > Date.now());
    t('technician PIN lockout persists across restart');
  }

  // restoring a backup cannot reset the lockout (DB marker tamper): local pin_* always wins
  {
    const fakeDb = (rows: Map<string, string>) => ({
      transaction: (fn: () => void) => () => fn(),
      prepare: (sql: string) => ({
        get: (k?: string) => (sql.includes('sqlite_master') ? undefined : rows.has(k!) ? { value: rows.get(k!) } : undefined),
        all: () => [...rows.keys()].map((key) => ({ key })),
        run: (...a: unknown[]) => {
          if (sql.startsWith('INSERT')) rows.set(a[0] as string, a[1] as string);
          if (sql.startsWith('DELETE')) rows.delete(a[0] as string);
          return {};
        },
      }),
    });
    const local = new Map([['pin_hash', 'local'], ['pin_blocked_until', '9999999999999'], ['pin_tech_7_fails', '4']]);
    const staged = new Map([['pin_hash', 'backup'], ['pin_blocked_until', '0'], ['pin_tech_9_fails', '1'], ['shop_name', 'x']]);
    mergeLocalLock(fakeDb(staged) as never, fakeDb(local) as never);
    assert.equal(staged.get('pin_hash'), 'local');
    assert.equal(staged.get('pin_blocked_until'), '9999999999999');
    assert.equal(staged.get('pin_tech_7_fails'), '4');
    assert.equal(staged.has('pin_tech_9_fails'), false);
    assert.equal(staged.get('shop_name'), 'x');
    t('backup restore keeps local PIN lockout state');
  }

  // update installer: size + digest verified when present (digest-absent policy unchanged)
  {
    const dir = freshDir();
    const payload = Buffer.from('installer-bytes');
    const sha = crypto.createHash('sha256').update(payload).digest('hex');
    const fetchFn = async () => new Response(payload, { status: 200 });
    await downloadInstallerResumable({ url: 'https://example.invalid/x', file: path.join(dir, 'a.exe'), size: payload.length, sha256: sha, fetchFn, onProgress: () => {} });
    await assert.rejects(downloadInstallerResumable({
      url: 'https://example.invalid/x', file: path.join(dir, 'b.exe'), size: payload.length,
      sha256: '0'.repeat(64), fetchFn, onProgress: () => {}, maxAttempts: 1, waitMs: 1,
    }), /checksum/);
    await assert.rejects(downloadInstallerResumable({
      url: 'https://example.invalid/x', file: path.join(dir, 'c.exe'), size: payload.length + 1,
      sha256: null, fetchFn, onProgress: () => {}, maxAttempts: 1, waitMs: 1,
    }), /size/);
    t('update installer size/digest verified when present');
  }

  console.log(`tamper_smoke OK (${passed} groups)`);
})().catch((e) => { console.error(e); process.exit(1); });
