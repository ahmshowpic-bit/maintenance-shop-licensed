import crypto from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type UpdateFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;

/** Resumable installer download: keeps the .part file, Range-resumes after drops, retries, verifies size + sha256. */
export async function downloadInstallerResumable(opts: {
  url: string; file: string; size: number; sha256?: string | null;
  fetchFn: UpdateFetch; onProgress: (pct: number) => void;
  maxAttempts?: number; waitMs?: number;
}): Promise<void> {
  const part = `${opts.file}.part`;
  const maxAttempts = opts.maxAttempts ?? 12;
  const waitMs = opts.waitMs ?? 5000;
  if (fs.existsSync(part) && fs.statSync(part).size > opts.size) fs.rmSync(part, { force: true });
  let lastPct = -1;
  const progress = (got: number) => {
    const pct = Math.min(99, Math.floor((got / opts.size) * 100));
    if (pct !== lastPct) { lastPct = pct; opts.onProgress(pct); }
  };
  for (let attempt = 1; ; attempt++) {
    try {
      let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
      if (have < opts.size) {
        const headers: Record<string, string> = { 'User-Agent': 'AhmedPro-Repair' };
        if (have > 0) headers.Range = `bytes=${have}-`;
        const res = await opts.fetchFn(opts.url, { headers, signal: AbortSignal.timeout(15 * 60_000) });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        const append = res.status === 206 && have > 0;
        if (!append) have = 0;
        progress(have);
        let got = have;
        const counter = async function* (src: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
          for await (const chunk of src) {
            got += chunk.length;
            if (got > opts.size) throw new Error('file bigger than announced');
            progress(got);
            yield chunk;
          }
        };
        await pipeline(Readable.fromWeb(res.body as never), counter, fs.createWriteStream(part, { flags: append ? 'a' : 'w' }));
      }
      if (!fs.existsSync(part) || fs.statSync(part).size !== opts.size) throw new Error('size mismatch');
      if (opts.sha256) {
        const hash = crypto.createHash('sha256');
        await pipeline(fs.createReadStream(part), async function* (src: AsyncIterable<Buffer>) {
          for await (const chunk of src) { hash.update(chunk); yield chunk; }
        }, async (src: AsyncIterable<Buffer>) => { for await (const _ of src) { /* drain */ } });
        if (hash.digest('hex') !== opts.sha256) { fs.rmSync(part, { force: true }); throw new Error('checksum mismatch'); }
      }
      fs.rmSync(opts.file, { force: true });
      fs.renameSync(part, opts.file);
      opts.onProgress(100);
      return;
    } catch (e) {
      if (attempt >= maxAttempts) throw e;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}
