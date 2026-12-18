// Run: npx tsx tests/staff_logic_smoke.ts — StaffService on a real SQLite (no HTTP): logins, limits, activity log, per-person shift summary.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ShimDb } from './sqlite-shim';
import { SettingsRepository } from '../backend/src/core/database/coreRepositories';
import { PinService } from '../backend/src/modules/settings/pin.service';
import { StaffService, classify, describeAction, isOpenPath, isShopWork, technicianBlocked } from '../backend/src/modules/settings/staff.service';

const db: any = new ShimDb();
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../backend/src/migrations');
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
  const sql = fs.readFileSync(path.join(dir, f), 'utf8');
  if (/@requires/.test(sql)) continue;               // FTS needs the real engine, not needed here
  db.exec(sql);
}
const settings = new SettingsRepository(db);
const pin = new PinService(settings);
const staff = new StaffService(db, settings, pin);
const run = (fn: () => unknown) => { try { return { ok: fn() }; } catch (e: any) { return { err: e }; } };

// pure helpers
assert.equal(describeAction('POST', '/repairs/12/payments'), 'الصيانة · إضافة دفعة');
assert.equal(describeAction('DELETE', '/inventory/items/3'), 'المخزون · حذف صنف');
assert.equal(describeAction('POST', '/inventory/items/3/adjust'), 'المخزون · تسوية');
assert.equal(describeAction('PATCH', '/customers/5'), 'العملاء · تعديل');
assert.ok(isOpenPath('GET', '/settings') && !isOpenPath('PUT', '/settings') && isOpenPath('POST', '/settings/auth/guest') && isOpenPath('PUT', '/settings/pin'));
assert.ok(technicianBlocked('GET', '/reports/summary') && technicianBlocked('POST', '/treasury/capital/deposit') && !technicianBlocked('GET', '/treasury/summary') && technicianBlocked('GET', '/settings/backups') && !technicianBlocked('GET', '/settings/shift-summary') && !technicianBlocked('POST', '/repairs'));
assert.deepEqual(classify('POST', '/repairs', {}), { kind: 'received', amount: null });
assert.deepEqual(classify('POST', '/repairs/quick', {}), { kind: 'quick', amount: null });
assert.deepEqual(classify('PATCH', '/repairs/7/status', { status: 'ready' }), { kind: 'ready', amount: null });
assert.deepEqual(classify('PATCH', '/repairs/7/status', { status: 'delivered' }), { kind: 'delivered', amount: null });
assert.deepEqual(classify('PATCH', '/repairs/7/status', { status: 'in_repair' }), { kind: null, amount: null });
assert.deepEqual(classify('POST', '/repairs/7/payments', { amount: 2500 }), { kind: 'payment', amount: 2500 });
assert.deepEqual(classify('PATCH', '/repairs/7', {}), { kind: null, amount: null });
assert.ok(isShopWork('/repairs/1') && isShopWork('/treasury/capital') && !isShopWork('/settings/staff'));
console.log('ok pure helpers');

// fake express guard call
function call(method: string, base: string, p: string, token?: string, body?: unknown) {
  let err: any; let finish: (() => void) | undefined; const locals: any = {};
  const req: any = { method, body, baseUrl: '/api' + base, path: p, header: (h: string) => (h === 'x-actor' ? token : undefined) };
  const res: any = { locals, statusCode: 200, once: (_e: string, cb: () => void) => { finish = cb; }, json: () => res };
  staff.guard(req, res, (e?: any) => { err = e; });
  return { err, actor: locals.actor, done: (code = 200) => { res.statusCode = code; finish?.(); } };
}

// ---- lock off
let r = call('GET', '/customers', '/');
assert.equal(r.err, undefined); assert.equal(r.actor.role, 'manager');
const t1 = staff.create('  سامي ', '1111'); assert.equal(t1.name, 'سامي');
assert.equal(run(() => staff.create('سامي', '2222')).err.code, 'CONFLICT');
assert.equal(run(() => staff.create('المدير', '2222')).err.code, 'CONFLICT');
const t2 = staff.create('منى', '3333');
console.log('ok lock off + technicians');

// ---- lock on
pin.set('1234');
r = call('GET', '/customers', '/'); assert.equal(r.err.status, 401); assert.equal(r.err.details.reason, 'session');
assert.equal(call('GET', '/settings', '/').err, undefined);
assert.equal(call('POST', '/settings', '/auth/login').err, undefined);
assert.equal(call('PUT', '/settings', '/').err.status, 401);
const info = staff.lockInfo(); assert.deepEqual([info.teaser, info.ready, info.late], [true, 0, 0]);
assert.deepEqual(staff.people().technicians.map((x) => x.name).sort(), ['سامي', 'منى'].sort());

assert.equal(run(() => staff.login('manager', '0000')).err.status, 401);
const mgr = staff.login('manager', '1234'); assert.equal(mgr.role, 'manager'); assert.ok(mgr.alert && mgr.alert.count === 1 && mgr.alert.targets[0] === 'المدير');
assert.equal(staff.login('manager', '1234').alert, null);
assert.equal(run(() => staff.login(t1.id, '9999')).err.status, 401);
const tk = staff.login(t1.id, '1111'); assert.deepEqual([tk.role, tk.name, tk.technicianId], ['technician', 'سامي', t1.id]);
assert.equal(run(() => staff.login(999, '1111')).err.status, 404);
console.log('ok logins + alert once');

// ---- limits
r = call('GET', '/customers', '/', tk.token); assert.equal(r.err, undefined); assert.equal(r.actor.name, 'سامي');
assert.equal(call('GET', '/reports', '/summary', tk.token).err.status, 403);
assert.equal(call('POST', '/treasury', '/capital/deposit', tk.token).err.status, 403);
assert.equal(call('GET', '/treasury', '/summary', tk.token).err, undefined);
assert.equal(call('PUT', '/settings', '/', tk.token).err.status, 403);
assert.equal(call('GET', '/settings', '/staff', tk.token).err.status, 403);
assert.equal(call('GET', '/settings', '/staff', mgr.token).err, undefined);
console.log('ok technician limits');

// ---- activity log
call('POST', '/customers', '/', tk.token).done(201);           // saved
call('POST', '/customers', '/', tk.token).done(422);           // refused → not logged
call('POST', '/repairs', '/12/payments', mgr.token).done(201);
call('GET', '/customers', '/', mgr.token).done(200);           // reads are never logged
const log = staff.activity({ limit: 10 });
assert.equal(log.length, 2, JSON.stringify(log));
assert.ok(log.some((x) => x.actorName === 'سامي' && x.action === 'العملاء · إضافة'));
assert.ok(log.some((x) => x.actorName === 'المدير' && x.action === 'الصيانة · إضافة دفعة'));
assert.equal(staff.list().find((x) => x.id === t1.id)!.opsToday, 1);
console.log('ok activity log');

// ---- what each person achieved today
call('POST', '/repairs', '/', tk.token, {}).done(201);                                       // سامي received 1
call('PATCH', '/repairs', '/5/status', tk.token, { status: 'ready' }).done(200);              // سامي ready 1
call('PATCH', '/repairs', '/6/status', tk.token, { status: 'delivered' }).done(200);          // سامي delivered 1
call('PATCH', '/repairs', '/7/status', tk.token, { status: 'in_repair' }).done(200);          // counts as work, but not as an achievement
call('POST', '/repairs', '/quick', mgr.token, {}).done(201);                                  // المدير received 1 + delivered 1
call('POST', '/repairs', '/5/payments', mgr.token, { amount: 25000 }).done(201);              // المدير collected 25000
call('POST', '/settings', '/staff', mgr.token, {}).done(201);                                 // staff change: logged, but not «shop work»

db.exec(`INSERT INTO customers (name) VALUES ('x')`);
const ins = (n: number, status: string, modifier: string) => db.exec(`INSERT INTO repairs (repair_number, device_code, customer_id, total, status, received_at) VALUES (${n}, 'DV-000${n}', 1, 0, '${status}', strftime('%Y-%m-%dT%H:%M:%fZ','now'${modifier}))`);
ins(1, 'ready', ''); ins(2, 'in_repair', ",'-5 days'"); ins(3, 'in_repair', ''); ins(4, 'in_repair', '');   // 3 received today, 1 old

const sm = staff.shiftSummary({ role: 'manager', id: null, name: 'المدير' });
assert.deepEqual(sm.devices, { received: 3, ready: 0, delivered: 0 });
assert.equal(sm.collected, 0);                                                                  // the shop's payment table is empty in this test
assert.ok(sm.logins!.length >= 3);
const row = (n: string) => sm.team!.find((x) => x.name === n)!;
assert.deepEqual(row('سامي'), { name: 'سامي', jobs: [], received: 1, ready: 1, delivered: 1, collected: 0, ops: 5 });
assert.deepEqual(row('المدير'), { name: 'المدير', jobs: [], received: 1, ready: 0, delivered: 1, collected: 25000, ops: 3 });
assert.deepEqual(row('غير مسجّل'), { name: 'غير مسجّل', unrecorded: true, ops: 0, jobs: [], received: 1, ready: 0, delivered: 0, collected: 0 });   // 3 in the shop − 2 attributed
assert.equal(sm.team![0]!.name, 'سامي'); assert.equal(sm.team![sm.team!.length - 1]!.name, 'غير مسجّل');
assert.deepEqual(sm.mine, row('المدير'));
const st = staff.shiftSummary({ role: 'technician', id: t1.id, name: 'سامي' });
assert.deepEqual(st.mine, { name: 'سامي', jobs: [], received: 1, ready: 1, delivered: 1, collected: null, ops: 5 });
assert.deepEqual([st.collected, st.team, st.logins], [null, null, null]);                      // no money, no other people's numbers
assert.deepEqual(st.devices, sm.devices);
assert.equal(staff.list().find((x) => x.id === t1.id)!.opsToday, 5);
const li = staff.lockInfo(); assert.deepEqual([li.ready, li.late], [1, 1]);
settings.set('lock_teaser', '0'); assert.deepEqual(staff.lockInfo(), { teaser: false, ready: 0, late: 0 }); settings.set('lock_teaser', '1');
console.log('ok summaries (who received / repaired / delivered / collected) + lock info');

// ---- lockout, new pin, switching off, guest
for (let i = 0; i < 5; i++) assert.equal(run(() => staff.login(t2.id, '0000')).err.status, 401);
assert.equal(run(() => staff.login(t2.id, '3333')).err.status, 429);
staff.login(t1.id, '1111');
staff.update(t1.id, { pin: '5555' });
assert.equal(call('GET', '/customers', '/', tk.token).err.status, 401);
const tk2 = staff.login(t1.id, '5555');
staff.update(t1.id, { active: false });
assert.equal(call('GET', '/customers', '/', tk2.token).err.status, 401);
assert.equal(run(() => staff.login(t1.id, '5555')).err.status, 404);
assert.equal(run(() => staff.guest()).err.status, 403);          // منى is still active
staff.update(t2.id, { active: false });
const g = staff.guest(); assert.deepEqual([g.role, g.name], ['technician', 'فني']);
assert.equal(call('GET', '/reports', '/summary', g.token).err.status, 403);
assert.equal(call('GET', '/customers', '/', g.token).err, undefined);
console.log('ok lockout / pin change / switch-off / guest');

// ---- logout, lock off
staff.logout(mgr.token); assert.equal(call('GET', '/customers', '/', mgr.token).err.status, 401);
pin.disable('1234'); staff.clearSessions();
assert.equal(call('GET', '/customers', '/').err, undefined);
console.log('ALL OK');
