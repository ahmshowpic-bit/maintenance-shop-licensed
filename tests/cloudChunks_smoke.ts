// Run: npx tsx tests/cloudChunks_smoke.ts — Drive upload chunk sizes, resume after a dropped connection, the session a
// failed attempt leaves behind, and the streamed download, against a LOCAL fake (not real Google Drive).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { GoogleDrive, UPLOAD_CHUNK, UPLOAD_CHUNK_MAX, UPLOAD_CHUNK_MIN, paceDelayMs, PACE_MAX_BPS } from '../electron/gdrive';

// The chunk is the phone's size (1 MiB), never the 4 MiB that needed 560 kbps to land inside one minute.
assert.equal(UPLOAD_CHUNK % (256 * 1024), 0);
assert.ok(UPLOAD_CHUNK <= 1024 * 1024 && UPLOAD_CHUNK >= UPLOAD_CHUNK_MIN, 'first chunk stays small enough for a slow line');
assert.ok(UPLOAD_CHUNK_MAX >= 4 * 1024 * 1024 && UPLOAD_CHUNK_MAX % (256 * 1024) === 0, 'the chunk may grow on a fast line');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chunks-'));

/** A fake Drive with a mode switch: 'ok', 'drop' (kill the next chunk request), 'hang' (never answer a chunk or a probe). */
interface Fake { port: number; stored: Buffer; ranges: string[]; probes: number; sessions: number; mode: 'ok' | 'drop' | 'hang'; set(m: Fake['mode']): void }
async function fakeDrive(): Promise<Fake> {
  const f: Fake = { port: 0, stored: Buffer.alloc(0), ranges: [], probes: 0, sessions: 0, mode: 'ok', set: (m) => { f.mode = m; } };
  const srv = http.createServer((req, res) => {
    const bufs: Buffer[] = [];
    req.on('data', (c: Buffer) => bufs.push(c));
    req.on('error', () => { /* the client aborted */ });
    req.on('end', () => {
      const body = Buffer.concat(bufs); const u = new URL(req.url ?? '/', 'http://x');
      const j = (c: number, o: unknown) => res.writeHead(c, { 'content-type': 'application/json' }).end(JSON.stringify(o));
      if (u.pathname === '/token') return j(200, { access_token: 'AT', expires_in: 3600, scope: 'https://www.googleapis.com/auth/drive.appdata' });
      if (u.pathname === '/upload/drive/v3/files') { f.sessions++; return res.writeHead(200, { location: `http://127.0.0.1:${f.port}/session/1` }).end(); }
      if (u.pathname === '/session/1') {
        const range = String(req.headers['content-range'] ?? '');
        // 'hang': answer normally until one chunk is on Drive, then stop answering (the client must time out, never wait forever)
        if (f.mode === 'hang' && f.stored.length >= UPLOAD_CHUNK) return;
        if (/^bytes \*\/\d+$/.test(range)) {                                      // "how much do you have?"
          f.probes++;
          if (f.stored.length === Number(range.split('/')[1])) return j(200, { id: 'f1' });
          return res.writeHead(308, f.stored.length ? { range: `bytes=0-${f.stored.length - 1}` } : {}).end();
        }
        const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range)!;
        const [s, e, total] = [Number(m[1]), Number(m[2]), Number(m[3])];
        if (f.mode === 'drop' && f.stored.length >= UPLOAD_CHUNK) { f.mode = 'ok'; req.socket.destroy(); return; }   // the line drops mid-file
        assert.equal(s, f.stored.length, 'a chunk starts where Drive says it ended');
        if (e + 1 < total) assert.equal(body.length % (256 * 1024), 0, 'a non-final chunk is a multiple of 256 KiB');
        f.ranges.push(range); f.stored = Buffer.concat([f.stored, body]);
        if (e + 1 < total) return res.writeHead(308, { range: `bytes=0-${f.stored.length - 1}` }).end();
        return j(200, { id: 'f1' });
      }
      if (u.pathname.startsWith('/drive/v3/files/f1')) {
        const r = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range)); const out = r ? f.stored.subarray(Number(r[1]), Number(r[2]) + 1) : f.stored;
        return void res.writeHead(r ? 206 : 200, { 'content-type': 'application/octet-stream' }).end(out);
      }
      j(404, {});
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); f.port = (srv.address() as AddressInfo).port;
  (f as unknown as { close(): void }).close = () => srv.close();
  return f;
}
const driveFor = (f: Fake, uploadTimeoutMs?: number, paceBps = 0): GoogleDrive => {
  const base = `http://127.0.0.1:${f.port}`;
  return new GoogleDrive({
    clientId: 'c', clientSecret: 's', openUrl: () => undefined, paceBps, ...(uploadTimeoutMs ? { uploadTimeoutMs } : {}),
    endpoints: { auth: `${base}/auth`, token: `${base}/token`, revoke: `${base}/revoke`, api: `${base}/drive/v3`, upload: `${base}/upload/drive/v3` },
  });
};

// 0. Pacing: the copy may use a share of the line, never more than the ceiling, and never all of it.
{
  assert.equal(paceDelayMs(1024 * 1024, 100, 0), 0, 'nothing to pace before the line has shown a rate');
  const capped = paceDelayMs(1024 * 1024, 100, 10 * 1024 * 1024);
  assert.equal(capped, Math.round((1024 * 1024 / PACE_MAX_BPS) * 1000) - 100, 'a fast line is held to the ceiling, not to its own speed');
  const slow = paceDelayMs(100_000, 1000, 100_000);          // a 100 KB/s line, one 100 KB chunk in one second
  assert.ok(slow >= 600, `a slow line gets most of its time back (waited ${slow} ms for a chunk that took 1000 ms)`);
  console.log('  ✓ pacing: a share of the measured rate, capped, never the whole line');
}

// 1. A whole upload: chunks in order, every byte identical, progress reaching 100%.
{
  const f = await fakeDrive(); const drive = driveFor(f);
  const src = path.join(tmp, 'src.bin'); const data = crypto.randomBytes(3 * 1024 * 1024 + 12345);
  fs.writeFileSync(src, data);
  const progress: number[] = [];
  await drive.upload('RT', 'x.msbak', src, {}, (p) => progress.push(p.sent));
  assert.ok(f.stored.equals(data), 'every byte arrived, in order');
  assert.equal(progress.at(-1), data.length, 'progress ends at the whole file');
  assert.equal(f.sessions, 1, 'one resumable session');
  (f as unknown as { close(): void }).close();
  console.log('  ✓ upload: 1 MiB chunks, bytes identical, progress ends at 100%');
}

// 1b. Pacing is real: a 2 MiB copy with a 1 MB/s allowance takes about two seconds, not milliseconds.
{
  const f = await fakeDrive(); const drive = driveFor(f, undefined, 1024 * 1024);
  const src = path.join(tmp, 'paced.bin'); const data = crypto.randomBytes(2 * 1024 * 1024);
  fs.writeFileSync(src, data);
  const started = Date.now();
  await drive.upload('RT', 'paced.msbak', src, {}, () => undefined);
  const took = Date.now() - started;
  assert.ok(f.stored.equals(data), 'the paced upload still lands every byte');
  assert.ok(took >= 1500, `a 2 MiB copy at 1 MB/s took ${took} ms, so it was held back rather than flooding the line`);
  (f as unknown as { close(): void }).close();
  console.log(`  ✓ a paced copy is held to its allowance (2 MiB in ${took} ms at 1 MB/s)`);
}

// 2. The line drops mid-file: the client asks Drive what it holds and continues, it does not start again at zero.
{
  const f = await fakeDrive(); const drive = driveFor(f);
  const src = path.join(tmp, 'drop.bin'); const data = crypto.randomBytes(4 * 1024 * 1024 + 999);
  fs.writeFileSync(src, data);
  f.mode = 'drop';
  await drive.upload('RT', 'drop.msbak', src, {}, () => undefined);
  assert.ok(f.stored.equals(data), 'the file is whole after a dropped connection');
  assert.ok(f.probes >= 1, 'Drive was asked how much it already had');
  assert.equal(f.sessions, 1, 'the same session was reused, not reopened');
  (f as unknown as { close(): void }).close();
  console.log('  ✓ a dropped connection resumes from the byte Drive confirmed');
}

// 3. An attempt that cannot finish leaves the session on disk, and the next attempt continues from there.
{
  const f = await fakeDrive(); const drive = driveFor(f, 300);
  const src = path.join(tmp, 'keep.bin'); const data = crypto.randomBytes(3 * 1024 * 1024 + 7);
  fs.writeFileSync(src, data);
  const session = path.join(tmp, 'keep.msbak.session');
  // The first chunk lands, then Drive stops answering: the attempt ends, the session file stays.
  f.set('hang');
  await assert.rejects(drive.upload('RT', 'keep.msbak', src, {}, () => undefined, { sessionFile: session }),
    (e: { code: string }) => e.code === 'upload_timeout', 'a stuck chunk is reported as a timeout, never as «no internet»');
  assert.ok(fs.existsSync(session), 'the session is kept for the next attempt');
  assert.ok(f.stored.length >= UPLOAD_CHUNK, 'some bytes are already on Drive');
  // The line comes back: the same file, the same session file, and it continues instead of re-sending from zero.
  f.set('ok');
  await drive.upload('RT', 'keep.msbak', src, {}, () => undefined, { sessionFile: session });
  assert.ok(f.stored.equals(data), 'the file completed across two attempts');
  assert.equal(f.sessions, 1, 'the second attempt reused the first session');
  assert.ok(!fs.existsSync(session), 'a finished upload clears its session file');
  (f as unknown as { close(): void }).close();
  console.log('  ✓ a failed attempt keeps its session; the next one continues from there');
}

// 4. The streamed download (unchanged): temp file then rename, byte range reads for the header.
{
  const f = await fakeDrive(); const drive = driveFor(f);
  const data = crypto.randomBytes(1024 * 1024); f.stored = data;
  const dst = path.join(tmp, 'dst.bin');
  await drive.download('RT', 'f1', dst);
  assert.ok(fs.readFileSync(dst).equals(data)); assert.ok(!fs.existsSync(`${dst}.part`));
  await drive.download('RT', 'f1', dst + '.r', { start: 10, end: 99 }); assert.ok(fs.readFileSync(dst + '.r').equals(data.subarray(10, 100)));
  (f as unknown as { close(): void }).close();
  console.log('  ✓ download: streamed to a temp file then renamed, byte range still works');
}

console.log('ALL OK (6)'); process.exit(0);
