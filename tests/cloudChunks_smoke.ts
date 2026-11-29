// Run: npx tsx tests/cloudChunks_smoke.ts — Drive upload chunk sizes and the streamed download, against a LOCAL fake (not real Google Drive).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { GoogleDrive, UPLOAD_CHUNK } from '../electron/gdrive';

assert.equal(UPLOAD_CHUNK % (256 * 1024), 0); assert.ok(UPLOAD_CHUNK >= 4 * 1024 * 1024 && UPLOAD_CHUNK <= 8 * 1024 * 1024);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chunks-'));
const src = path.join(tmp, 'src.bin');
const data = crypto.randomBytes(9 * 1024 * 1024 + 12345);          // 3 chunks: 4 MiB, 4 MiB, rest
fs.writeFileSync(src, data);
const sizes: number[] = []; let stored = Buffer.alloc(0); let port = 0;
const srv = http.createServer((req, res) => {
  const bufs: Buffer[] = []; req.on('data', (c: Buffer) => bufs.push(c)); req.on('end', () => {
    const body = Buffer.concat(bufs); const u = new URL(req.url ?? '/', 'http://x');
    const j = (c: number, o: unknown) => res.writeHead(c, { 'content-type': 'application/json' }).end(JSON.stringify(o));
    if (u.pathname === '/token') return j(200, { access_token: 'AT', expires_in: 3600, scope: 'https://www.googleapis.com/auth/drive.appdata' });
    if (u.pathname === '/upload/drive/v3/files') return res.writeHead(200, { location: `http://127.0.0.1:${port}/session/1` }).end();
    if (u.pathname === '/session/1') {
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(req.headers['content-range']))!;
      const [s, e, total] = [Number(m[1]), Number(m[2]), Number(m[3])];
      assert.equal(s, stored.length); sizes.push(body.length); stored = Buffer.concat([stored, body]);
      if (e + 1 < total) { assert.equal(body.length % (256 * 1024), 0, 'non-final chunk must be a multiple of 256 KiB'); return void res.writeHead(308).end(); }
      return j(200, { id: 'f1' });
    }
    if (u.pathname.startsWith('/drive/v3/files/f1')) {
      const r = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range)); const out = r ? stored.subarray(Number(r[1]), Number(r[2]) + 1) : stored;
      return void res.writeHead(r ? 206 : 200, { 'content-type': 'application/octet-stream' }).end(out);
    }
    j(404, {});
  });
});
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); port = (srv.address() as AddressInfo).port;
const base = `http://127.0.0.1:${port}`;
const drive = new GoogleDrive({ clientId: 'c', clientSecret: 's', openUrl: () => undefined, endpoints: { auth: `${base}/auth`, token: `${base}/token`, revoke: `${base}/revoke`, api: `${base}/drive/v3`, upload: `${base}/upload/drive/v3` } });
const progress: number[] = [];
await drive.upload('RT', 'x.msbak', src, {}, (p) => progress.push(p.sent));
assert.deepEqual(sizes, [UPLOAD_CHUNK, UPLOAD_CHUNK, data.length - 2 * UPLOAD_CHUNK]); assert.ok(stored.equals(data)); assert.equal(progress.at(-1), data.length);
console.log('  ✓ upload: 4 MiB chunks, in order, bytes identical, progress ends at 100%');
const dst = path.join(tmp, 'dst.bin');
await drive.download('RT', 'f1', dst); assert.ok(fs.readFileSync(dst).equals(data)); assert.ok(!fs.existsSync(`${dst}.part`));
console.log('  ✓ download: streamed to a temp file then renamed, identical bytes, no .part left');
await drive.download('RT', 'f1', dst + '.r', { start: 10, end: 99 }); assert.ok(fs.readFileSync(dst + '.r').equals(data.subarray(10, 100)));
console.log('  ✓ download of a byte range (header read) still works');
srv.close(); console.log('ALL OK (3)'); process.exit(0);
