// Run: npx tsx tests/license_smoke.ts — licenses are signed exactly like the offline license tool does (WebCrypto ECDSA P-256, raw r||s)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { daysBetween, evaluateLicense, extractLicense, localDate, verifyLicenseText, type PublicJwk } from '../backend/src/core/license/license';
import { makeDeviceId } from '../backend/src/core/license/deviceId';
import { LICENSE_PUBLIC_KEY } from '../backend/src/core/license/publicKey';
import { hasUsableLicense, LicenseService, MemoryLicenseStorage } from '../backend/src/core/license/licenseService';
import { licenseGuard } from '../backend/src/core/middleware/licenseGuard';

const b64u = (b: ArrayBuffer | Uint8Array) => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString('base64url');

(async () => {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const j = await crypto.subtle.exportKey('jwk', kp.publicKey);
  const pub: PublicJwk = { kty: 'EC', crv: 'P-256', x: j.x!, y: j.y! };
  const issue = async (o: { d: string; n?: string; e: string; k?: number; i?: string }, key = kp.privateKey) => {
    const p = b64u(new TextEncoder().encode(JSON.stringify({ v: 1, d: o.d, n: o.n ?? 'محل الأمل', i: o.i ?? '2026-10-14', e: o.e, k: o.k ?? 1 })));
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(p));
    return `LIC1.${p}.${b64u(sig)}`;
  };

  // the key embedded in the app is a real P-256 point
  assert.doesNotThrow(() => crypto.createPublicKey({ key: LICENSE_PUBLIC_KEY, format: 'jwk' }));

  // device id: stable, formatted, app-specific
  const dev = makeDeviceId('9f3c0d7e-1111-4222-8333-444455556666');
  assert.match(dev, /^[0-9A-F]{4}(-[0-9A-F]{4}){4}$/);
  assert.equal(dev, makeDeviceId('9f3c0d7e-1111-4222-8333-444455556666'));
  assert.notEqual(dev, makeDeviceId('another-machine'));

  // verification
  const now = new Date(2026, 9, 14, 10, 0, 0);          // 2026-10-14 local
  const lic = await issue({ d: dev, e: '2027-10-14' });
  const v = verifyLicenseText(lic, pub); assert.ok(v.ok && v.payload.n === 'محل الأمل');
  assert.equal(verifyLicenseText(lic, LICENSE_PUBLIC_KEY).ok, false);                       // other key → rejected
  const parts = lic.split('.'); const forged = { ...JSON.parse(Buffer.from(parts[1]!, 'base64url').toString()), e: '2099-01-01' };
  assert.equal(verifyLicenseText(`LIC1.${b64u(new TextEncoder().encode(JSON.stringify(forged)))}.${parts[2]}`, pub).ok, false);   // edited expiry
  const other = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  assert.equal(verifyLicenseText(await issue({ d: dev, e: '2027-10-14' }, other.privateKey), pub).ok, false);                     // signed by a stranger
  assert.equal(extractLicense(`أهلًا\nكود التفعيل:\n${lic.slice(0, 40)}\n${lic.slice(40)}\nشكراً`), lic);                        // whole WhatsApp message, wrapped lines
  assert.equal(extractLicense('hello'), null);
  // LIC2 final spec: signature over UTF-8 "LIC2."+segment (not the segment alone),
  // payload {v:2,d,n,i,e,k,t,x,nonce,p,pl,f,fv:2} with the 11 tool entitlements
  const lic2Payload = { v: 2, d: dev, n: 'محل الأمل', i: '2026-10-14', e: '2027-10-14', k: 2, t: now.getTime(), x: new Date(2027, 9, 14).getTime(), nonce: b64u(new Uint8Array(16).fill(7)), p: 1, pl: 'term', f: ['sync', 'repairs', 'backup'], fv: 2 };
  const seg2 = b64u(new TextEncoder().encode(JSON.stringify(lic2Payload)));
  const sig2 = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, new TextEncoder().encode(`LIC2.${seg2}`));
  const v2 = verifyLicenseText(`LIC2.${seg2}.${b64u(sig2)}`, pub);
  assert.ok(v2.ok && v2.payload.v === 2 && v2.payload.fv === 2);
  const sigSegOnly = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, new TextEncoder().encode(seg2));
  assert.equal(verifyLicenseText(`LIC2.${seg2}.${b64u(sigSegOnly)}`, pub).ok, false);   // segment-only signing is LIC1, never LIC2

  // dates
  assert.equal(localDate(now), '2026-10-14'); assert.equal(daysBetween('2026-10-14', '2027-10-14'), 365); assert.equal(daysBetween('2026-10-14', '2026-10-14'), 0);

  // evaluation
  const ev = (o: Partial<Parameters<typeof evaluateLicense>[0]>) => evaluateLicense({ licenseText: lic, deviceId: dev, now, lastSeenMs: null, pub, ...o });
  let s = ev({}); assert.equal(s.state, 'active'); assert.equal(s.daysLeft, 365); assert.equal(s.owner, 'محل الأمل');
  assert.equal(ev({ licenseText: null }).state, 'none');
  assert.equal(ev({ licenseText: 'LIC1.abc.def' }).state, 'invalid');
  assert.equal(ev({ deviceId: makeDeviceId('x') }).state, 'mismatch');
  assert.equal(ev({ deviceId: dev.toLowerCase().replace(/-/g, '-') }).state, 'active');     // case-insensitive
  assert.equal(ev({ now: new Date(2027, 9, 13, 23, 59) }).state, 'active');                 // last day still valid
  s = ev({ now: new Date(2027, 9, 14, 0, 1) }); assert.equal(s.state, 'expired'); assert.equal(s.daysLeft, 0);   // expires at the start of the expiry date
  assert.equal(ev({ lastSeenMs: now.getTime() + 3 * 864e5 }).state, 'clock');               // clock rolled back 3 days
  assert.equal(ev({ lastSeenMs: now.getTime() + 3600e3 }).state, 'active');                 // within tolerance
  assert.ok(hasUsableLicense(ev({})) && !hasUsableLicense(ev({ licenseText: null })) && !hasUsableLicense(ev({ deviceId: 'OTHER' })));

  // service: activate / renew / persistence / clock marker
  const storage = new MemoryLicenseStorage();
  const mem = { get lic() { return storage.license; }, get seen() { const s0 = storage.slots[0]; return s0?.state === 'ok' ? s0.marker.ms : null; } };
  let clock = now;
  const svc = new LicenseService({ deviceId: dev, storage, pub, now: () => clock });
  assert.equal(svc.status().state, 'none');
  assert.throws(() => svc.activate('garbage'), /غير مكتمل/);
  assert.throws(() => svc.activate(lic.slice(0, -4) + 'AAAA'), /غير صحيح/);
  const forOther = await issue({ d: makeDeviceId('x'), e: '2027-10-14' }), stale = await issue({ d: dev, i: '2026-09-01', e: '2026-10-01' });
  assert.throws(() => svc.activate(forOther), /جهاز آخر/);
  assert.throws(() => svc.activate(stale), /منتهي/);
  assert.equal(svc.activate(`الكود:\n${lic}`).state, 'active'); assert.equal(mem.lic, lic);
  assert.equal(new LicenseService({ deviceId: dev, storage, pub, now: () => clock }).status().state, 'active');            // survives restart
  svc.refresh(); assert.equal(mem.seen, clock.getTime());
  clock = new Date(2026, 9, 5);                                                              // user sets the clock back 9 days
  assert.equal(svc.status().state, 'clock');
  // online recovery: server agrees with the PC clock -> the marker was the wrong one; offline / server disagrees -> stays read-only
  assert.equal(await svc.recoverClock(async () => null), false);
  assert.equal(await svc.recoverClock(async () => { throw new Error('offline'); }), false);
  assert.equal(await svc.recoverClock(async () => clock.getTime() + 3 * 864e5), false);       // the PC clock really is wrong
  assert.equal(svc.status().state, 'clock');
  assert.equal(await svc.recoverClock(async () => clock.getTime() + 60e3), true);
  assert.equal(svc.status().state, 'active'); assert.equal(mem.seen, clock.getTime());
  assert.equal(await svc.recoverClock(async () => clock.getTime()), false);                    // nothing to recover
  const renewal = await issue({ d: dev, e: '2028-10-14', k: 2 });
  assert.equal(svc.activate(renewal).state, 'active');                                       // owner's remedy: new code resets the marker
  assert.equal(svc.status().activations, 2);
  clock = new Date(2028, 9, 15); assert.equal(svc.status().state, 'expired');

  // guard
  const run = (service: Pick<LicenseService, 'status'>, method: string, path: string) => {
    let err: any = 'none'; licenseGuard(service)({ method, path } as any, {} as any, (e?: any) => { err = e ?? null; });
    return err as null | { code: string; status: number };
  };
  const at = (state: string) => ({ status: () => ({ ...svc.status(), state }) as any });
  assert.equal(run(at('active'), 'POST', '/repairs'), null);
  assert.equal(run(at('expired'), 'GET', '/repairs'), null);
  assert.equal(run(at('expired'), 'POST', '/repairs')?.code, 'LICENSE_EXPIRED');
  assert.equal(run(at('expired'), 'DELETE', '/customers/3')?.status, 403);
  assert.equal(run(at('expired'), 'PATCH', '/inventory/items/1')?.code, 'LICENSE_EXPIRED');
  assert.equal(run(at('expired'), 'POST', '/settings/backups'), null);                       // can still back up
  assert.equal(run(at('expired'), 'POST', '/settings/backups/x.msbak/verify'), null);
  assert.equal(run(at('expired'), 'POST', '/settings/pin/verify'), null);                    // an expired license must not lock the owner out behind his PIN
  assert.equal(run(at('expired'), 'POST', '/settings/pin/recover'), null);
  assert.equal(run(at('expired'), 'PUT', '/settings/pin')?.code, 'LICENSE_EXPIRED');         // but changing it is a write
  assert.equal(run(at('expired'), 'POST', '/settings/backups/x.msbak/restore')?.code, 'LICENSE_EXPIRED');
  assert.equal(run(at('clock'), 'POST', '/treasury/capital/deposit')?.code, 'LICENSE_EXPIRED');
  assert.equal(run(at('expired'), 'POST', '/license/activate'), null);                       // renewal is always reachable
  assert.equal(run(at('none'), 'GET', '/repairs')?.code, 'LICENSE_REQUIRED');
  assert.equal(run(at('none'), 'GET', '/license/status'), null);
  assert.equal(run(at('mismatch'), 'GET', '/dashboard')?.code, 'LICENSE_REQUIRED');

  console.log('license_smoke OK');
})().catch((e) => { console.error(e); process.exit(1); });

