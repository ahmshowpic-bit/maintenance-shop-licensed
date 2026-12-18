// Run: npx tsx tests/staff_smoke.ts — technicians (own PIN), sessions, server-side limits, activity log, lock-screen info.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../backend/src/app';
import { buildContainer } from '../backend/src/container';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { describeAction, isOpenPath, technicianBlocked } from '../backend/src/modules/settings/staff.service';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'staff-test-'));
const app0 = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: app0.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app0.capabilities });
const c = buildContainer({ db: app0.db, capabilities: app0.capabilities });
const server = createApp({ routers: c.routers, logger: { error: () => {} } }).listen(0);
const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

type Res = { status: number; body: any };
async function api(method: string, url: string, body?: unknown, token?: string): Promise<Res> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers['x-actor'] = token;
  const r = await fetch(root + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.success, true); return r.body.data; };
const fail = (r: Res, status: number) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.success, false); return r.body.error; };
let passed = 0; const t = (s: string) => { passed++; console.log(`  ✓ ${s}`); };

// ---------- pure helpers ----------
assert.equal(describeAction('POST', '/repairs/12/payments'), 'الصيانة · إضافة دفعة');
assert.equal(describeAction('DELETE', '/inventory/items/3'), 'المخزون · حذف صنف');
assert.equal(describeAction('POST', '/inventory/items/3/adjust'), 'المخزون · تسوية');
assert.equal(describeAction('PATCH', '/customers/5'), 'العملاء · تعديل');
assert.ok(isOpenPath('GET', '/settings') && !isOpenPath('PUT', '/settings') && isOpenPath('POST', '/settings/auth/login') && isOpenPath('PUT', '/settings/pin') && !isOpenPath('GET', '/customers'));
assert.ok(technicianBlocked('GET', '/reports/summary') && technicianBlocked('POST', '/treasury/capital/deposit') && !technicianBlocked('GET', '/treasury/summary') && technicianBlocked('GET', '/settings/backups') && !technicianBlocked('GET', '/settings/shift-summary') && !technicianBlocked('POST', '/repairs'));
t('labels and permission tables');

// ---------- lock OFF: single user, nothing is checked ----------
ok(await api('GET', '/customers'));
fail(await api('POST', '/settings/auth/login', { who: 'manager', pin: '1234' }), 401);                 // no PIN set yet → nothing to match
const tech = ok(await api('POST', '/settings/staff', { name: '  سامي  ', pin: '1111' }), 201);
assert.equal(tech.name, 'سامي'); assert.equal(tech.active, true);
fail(await api('POST', '/settings/staff', { name: 'سامي', pin: '2222' }), 409);                                  // names are unique
fail(await api('POST', '/settings/staff', { name: 'المدير', pin: '2222' }), 409);                                 // «المدير» is reserved
fail(await api('POST', '/settings/staff', { name: 'x', pin: '12' }), 422);
ok(await api('POST', '/settings/staff', { name: 'منى', pin: '3333' }), 201);
t('lock off: everything open; technicians can be added (unique names, 4-digit PIN)');

// ---------- turn the lock on ----------
ok(await api('PUT', '/settings/pin', { pin: '1234' }));
assert.equal(fail(await api('GET', '/customers'), 401).details.reason, 'session');                       // no session → refused
fail(await api('GET', '/customers', undefined, 'not-a-token'), 401);
ok(await api('GET', '/settings'));                                                                        // the lock screen needs these
const info = ok(await api('GET', '/settings/lock-info'));
assert.deepEqual([info.teaser, info.ready, info.late], [true, 0, 0]); assert.equal(typeof info.shopName, 'string');
assert.deepEqual(ok(await api('GET', '/settings/auth/people')).technicians.map((x: any) => x.name).sort(), ['منى', 'سامي'].sort());
t('lock on: no session = 401, lock-screen endpoints stay open');

// ---------- logins ----------
fail(await api('POST', '/settings/auth/login', { who: 'manager', pin: '0000' }), 401);
const mgr = ok(await api('POST', '/settings/auth/login', { who: 'manager', pin: '1234' }));
assert.equal(mgr.role, 'manager'); assert.equal(mgr.name, 'المدير'); assert.ok(mgr.token.length >= 32);
assert.ok(mgr.alert && mgr.alert.count >= 1 && mgr.alert.targets.includes('المدير'));                    // the wrong PIN is reported once…
assert.equal(ok(await api('POST', '/settings/auth/login', { who: 'manager', pin: '1234' })).alert, null); // …and not again
fail(await api('POST', '/settings/auth/login', { who: tech.id, pin: '9999' }), 401);
const tk = ok(await api('POST', '/settings/auth/login', { who: tech.id, pin: '1111' }));
assert.deepEqual([tk.role, tk.name, tk.technicianId, tk.alert], ['technician', 'سامي', tech.id, null]);
fail(await api('POST', '/settings/auth/login', { who: 9999, pin: '1111' }), 404);
t('manager and technician login; wrong PIN reported to the manager once');

// ---------- server-side limits ----------
ok(await api('GET', '/customers', undefined, tk.token));
ok(await api('GET', '/dashboard', undefined, tk.token));
fail(await api('GET', '/reports/summary?period=today', undefined, tk.token), 403);
fail(await api('POST', '/treasury/capital/deposit', { amount: 100 }, tk.token), 403);
fail(await api('PUT', '/settings', { shopName: 'x' }, tk.token), 403);
fail(await api('GET', '/settings/staff', undefined, tk.token), 403);
fail(await api('GET', '/settings/backups', undefined, tk.token), 403);
ok(await api('GET', '/settings/staff', undefined, mgr.token));
ok(await api('GET', '/treasury/summary', undefined, mgr.token));
t('technician: repairs/stock/customers yes; reports, treasury writes, settings, staff = 403; manager unrestricted');

// ---------- activity log ----------
const cust = ok(await api('POST', '/customers', { name: 'عميل تجربة', phone: '01011112222' }, tk.token), 201);
assert.ok(cust.id || cust.data?.id || cust);
ok(await api('POST', '/customers', { name: 'عميل المدير', phone: '01033334444' }, mgr.token), 201);
const log = ok(await api('GET', '/settings/staff/activity?limit=10', undefined, mgr.token));
assert.ok(log.some((r: any) => r.actorName === 'سامي' && r.action === 'العملاء · إضافة'), JSON.stringify(log));
assert.ok(log.some((r: any) => r.actorName === 'المدير'));
assert.equal(ok(await api('GET', `/settings/staff/activity?actor=${encodeURIComponent('سامي')}`, undefined, mgr.token)).every((r: any) => r.actorName === 'سامي'), true);
assert.equal(ok(await api('GET', '/settings/staff', undefined, mgr.token)).find((x: any) => x.id === tech.id).opsToday, 1);
fail(await api('POST', '/customers', { name: '' }, tk.token), 422);                                       // a refused save is not logged
assert.equal(ok(await api('GET', '/settings/staff/activity?limit=50', undefined, mgr.token)).length, log.length);
t('every saved change is logged with the person\'s name (refused ones are not)');

// ---------- shift summary + lock info ----------
const sm = ok(await api('GET', '/settings/shift-summary', undefined, mgr.token));
assert.equal(sm.role, 'manager'); assert.equal(sm.collected, 0); assert.ok(Array.isArray(sm.logins) && sm.logins.length >= 3); assert.ok(sm.team.some((x: any) => x.name === 'سامي' && x.ops === 1));
const st = ok(await api('GET', '/settings/shift-summary', undefined, tk.token));
assert.deepEqual([st.role, st.mine.ops, st.mine.collected, st.collected, st.logins, st.team], ['technician', 1, null, null, null, null]);   // no money, no other people's data
ok(await api('PUT', '/settings', { lockTeaser: false }, mgr.token));
assert.equal(ok(await api('GET', '/settings/lock-info')).teaser, false);
ok(await api('PUT', '/settings', { autoLockMinutes: 10, lockTeaser: true }, mgr.token));
const sset = ok(await api('GET', '/settings'));
assert.deepEqual([sset.autoLockMinutes, sset.lockTeaser], [10, true]);
fail(await api('PUT', '/settings', { autoLockMinutes: 7 }, mgr.token), 422);
t('shift summary (money only for the manager), lock teaser and auto-lock settings');

// ---------- lockout, new PIN, switching off ----------
const other = ok(await api('GET', '/settings/staff', undefined, mgr.token)).find((x: any) => x.name === 'منى');
for (let i = 0; i < 5; i++) fail(await api('POST', '/settings/auth/login', { who: other.id, pin: '0000' }), 401);
fail(await api('POST', '/settings/auth/login', { who: other.id, pin: '3333' }), 429);                       // 5 misses pause her for 30 s
ok(await api('POST', '/settings/auth/login', { who: tech.id, pin: '1111' }));                                // …but not the others
ok(await api('PUT', `/settings/staff/${tech.id}`, { pin: '5555' }, mgr.token));
fail(await api('GET', '/customers', undefined, tk.token), 401);                                              // a new PIN ends his open session
const tk2 = ok(await api('POST', '/settings/auth/login', { who: tech.id, pin: '5555' }));
ok(await api('PUT', `/settings/staff/${tech.id}`, { active: false }, mgr.token));
fail(await api('GET', '/customers', undefined, tk2.token), 401);
fail(await api('POST', '/settings/auth/login', { who: tech.id, pin: '5555' }), 404);
assert.deepEqual(ok(await api('GET', '/settings/auth/people')).technicians.map((x: any) => x.name), ['منى']);
t('5 misses pause that person only; new PIN / switching off ends his sessions and hides him from the lock screen');

// ---------- guest technician (no PIN) only while nobody is registered ----------
fail(await api('POST', '/settings/auth/guest', {}), 403);
ok(await api('PUT', `/settings/staff/${other.id}`, { active: false }, mgr.token));
const guest = ok(await api('POST', '/settings/auth/guest', {}));
assert.deepEqual([guest.role, guest.name], ['technician', 'فني']);
ok(await api('GET', '/customers', undefined, guest.token));
fail(await api('GET', '/reports/summary?period=today', undefined, guest.token), 403);
t('«دخول كفني» without a PIN works only while no technician is registered, and is limited like any technician');

// ---------- logout and turning the lock off ----------
ok(await api('POST', '/settings/auth/logout', {}, mgr.token));
fail(await api('GET', '/customers', undefined, mgr.token), 401);
const mgr2 = ok(await api('POST', '/settings/auth/login', { who: 'manager', pin: '1234' }));
ok(await api('POST', '/settings/pin/disable', { pin: '1234' }));
ok(await api('GET', '/customers'));                                                                          // lock off again → open, no token needed
ok(await api('GET', '/customers', undefined, mgr2.token));
t('logout ends the session; turning the lock off opens everything again');

console.log(`\nstaff smoke: ${passed} groups passed`);
server.close();
