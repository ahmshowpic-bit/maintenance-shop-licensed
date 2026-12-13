// Run: npx tsx tests/sync_drive_smoke.ts — the exchange through the REAL Drive code path: GoogleDrive against a local fake
// of Google's endpoints (list / multipart create / PATCH media / GET alt=media), the real DriveSyncFolder, and the real
// SyncService the window and the router call. Two databases, one shared hidden folder, exactly as on his desk and phone.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { GoogleDrive } from '../electron/gdrive';
import { DriveSyncFolder } from '../electron/syncDrive';
import { SyncService } from '../backend/src/modules/sync/sync.service';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce } from '../backend/src/core/sync/transport';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-drive-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };

// ---- a local fake of Google Drive's appDataFolder, with the calls the sync folder makes
interface F { id: string; name: string; body: Buffer; props: Record<string, string> }
const files = new Map<string, F>();
let creates = 0, updates = 0, reads = 0, listings = 0, nextId = 1;
let failNextWrite = false;
let port = 0;
const srv = http.createServer((req, res) => {
  const bufs: Buffer[] = []; req.on('data', (c: Buffer) => bufs.push(c)); req.on('end', () => {
    const body = Buffer.concat(bufs); const u = new URL(req.url ?? '/', 'http://x');
    const j = (c: number, o: unknown) => res.writeHead(c, { 'content-type': 'application/json' }).end(JSON.stringify(o));
    if (u.pathname === '/token') return j(200, { access_token: 'AT', expires_in: 3600, scope: 'https://www.googleapis.com/auth/drive.appdata' });
    if (u.pathname === '/drive/v3/files' && req.method === 'GET') {
      listings++;
      return j(200, { files: [...files.values()].map((f) => ({ id: f.id, name: f.name, createdTime: '2026-12-14T00:00:00Z', size: String(f.body.length), appProperties: f.props })) });
    }
    if (u.pathname === '/upload/drive/v3/files' && req.method === 'POST') {
      if (failNextWrite) { failNextWrite = false; return j(500, { error: { status: 'INTERNAL' } }); }
      const boundary = /boundary=([^;]+)/.exec(String(req.headers['content-type']))![1]!;
      const text = body.toString('utf8');
      const parts = text.split(`--${boundary}`).filter((p) => p.includes('Content-Type'));
      const meta = JSON.parse(parts[0]!.slice(parts[0]!.indexOf('\r\n\r\n') + 4).trim()) as { name: string; appProperties?: Record<string, string> };
      const raw = parts[1]!;
      const start = raw.indexOf('\r\n\r\n') + 4;
      const content = raw.slice(start, raw.lastIndexOf('\r\n'));
      const id = `f${nextId++}`;
      creates++;
      files.set(id, { id, name: meta.name, body: Buffer.from(content, 'utf8'), props: meta.appProperties ?? {} });
      return j(200, { id });
    }
    const patch = /^\/upload\/drive\/v3\/files\/([^?]+)/.exec(u.pathname);
    if (patch && req.method === 'PATCH') {
      if (failNextWrite) { failNextWrite = false; return j(500, { error: { status: 'INTERNAL' } }); }
      const f = files.get(patch[1]!); if (!f) return j(404, {});
      f.body = body; updates++;
      return j(200, { id: f.id });
    }
    const get = /^\/drive\/v3\/files\/([^?]+)$/.exec(u.pathname);
    if (get && req.method === 'GET') {
      const f = files.get(get[1]!); if (!f) return j(404, {});
      reads++;
      return void res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(f.body);
    }
    j(404, {});
  });
});
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); port = (srv.address() as AddressInfo).port;
const base = `http://127.0.0.1:${port}`;
const drive = new GoogleDrive({
  clientId: 'c', clientSecret: 's', openUrl: () => undefined,
  endpoints: { auth: `${base}/auth`, token: `${base}/token`, revoke: `${base}/revoke`, api: `${base}/drive/v3`, upload: `${base}/upload/drive/v3` },
});
// one Google account, one hidden folder: both devices write into the same one, as they will on his desk
const pcFolder = new DriveSyncFolder({ drive, token: () => 'RT' });
const phoneFolder = new DriveSyncFolder({ drive, token: () => 'RT' });

const PC = open('pc.db'); const PH = open('ph.db');
const pc = new NodeADb(PC.db); const ph = new NodeADb(PH.db);
const svc = new SyncService({ db: PC.db, device: 'pc', peer: 'android', drive: () => pcFolder });
const phone = () => syncOnce(ph, { device: 'android', peer: 'pc', store: phoneFolder });

// ---- the shop: a customer and a repair on the phone, before anything is linked on the PC
PH.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','0100')").run();
PH.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair')").run();

const first = await svc.run();
// the PC has nothing of its own yet, so it says nothing: no file until it has work to publish
check('a device with nothing to say writes no packet', first.sent === 0 && files.size === 0, `${files.size} file(s) after the first run`);
check('the folder holds only sync files, by name', [...files.values()].every((f) => f.name.startsWith('sync/')), [...files.values()].map((f) => f.name).join(', '));

// the phone publishes, the PC takes it
await phone();
const run2 = await svc.run();
check('the phone\'s repair lands on the PC through Drive', (PC.db.prepare('SELECT COUNT(*) AS n FROM repairs').get() as { n: number }).n === 1 && run2.received > 0, JSON.stringify({ received: run2.received }));


// the same customer edited on both: one question, and his answer travels back through Drive
PC.db.prepare("UPDATE customers SET notes = 'من الكومبيوتر' WHERE id = 1").run();
PH.db.prepare("UPDATE customers SET notes = 'من الموبايل' WHERE id = 1").run();
await phone(); await svc.run();
const qs = await svc.conflicts();
check('the two edits become ONE question, with both values', qs.length === 1 && qs[0]!.fields.some((f) => f.column === 'notes'), JSON.stringify(qs[0]?.fields ?? []));
check('the question names the row in his words', qs[0]!.label === 'محمد', qs[0]!.label);
await svc.resolveConflict(qs[0]!.id, 'local');
await phone(); await svc.run(); await phone(); await svc.run();
check('after «احتفظ بقيمة الكمبيوتر» both sides hold it and nothing is asked again',
  (PH.db.prepare('SELECT notes FROM customers WHERE id = 1').get() as { notes: string }).notes === 'من الكومبيوتر'
  && (PC.db.prepare('SELECT notes FROM customers WHERE id = 1').get() as { notes: string }).notes === 'من الكومبيوتر'
  && (await svc.conflicts()).length === 0, (await svc.conflicts()).length + ' open');

// a Drive write that fails is reported, and the work is still pending afterwards
PH.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (2,'DV-0002',2,1,70000,70000,'in_repair')").run();
failNextWrite = true;
const threw = await phone().then(() => null).catch((e: Error) => e.message);
check('a failed upload is reported, not swallowed', !!threw, threw ?? 'no error');
const phonePending = (PH.db.prepare('SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL').get() as { n: number }).n;
await svc.run();
check('…the computer stays behind and the phone still holds the work', phonePending > 0 && (PC.db.prepare('SELECT COUNT(*) AS n FROM repairs').get() as { n: number }).n === 1, `phone pending=${phonePending} pc repairs=${(PC.db.prepare('SELECT COUNT(*) AS n FROM repairs').get() as { n: number }).n}`);
await phone(); await svc.run();
check('…and the next exchange catches up', (PC.db.prepare('SELECT COUNT(*) AS n FROM repairs').get() as { n: number }).n === 2, `pc repairs=${(PC.db.prepare('SELECT COUNT(*) AS n FROM repairs').get() as { n: number }).n}`);

// the status the window shows
const st = await svc.status();
check('the status the card shows is the three numbers', typeof st.pending === 'number' && typeof st.conflicts === 'number' && typeof st.notices === 'number', JSON.stringify(st));
check('nothing in the folder is a stray copy', [...files.values()].every((f) => /^sync\/(packet|ack)-(android|pc)\.json$/.test(f.name)) && files.size === 4, [...files.values()].map((f) => f.name).join(', '));
check('reads went through the same code path (list + media download)', listings > 0 && reads > 0, `listings=${listings} reads=${reads}`);
// every exchange rewrites the same four names in place: Drive must not collect a copy per exchange
check('each name was created once and then REPLACED in place', creates === 4 && updates > 0, `creates=${creates} updates=${updates}`);

PC.close(); PH.close(); srv.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
