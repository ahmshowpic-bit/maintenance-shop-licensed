import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AddressInfo } from 'node:net';
import { cloudError, CloudError, type CloudDrive, type CloudFile } from '../backend/src/modules/settings/cloudDrive';

/** The few bits of fetch we use, typed locally so the build does not depend on which global Response typings are loaded. */
interface Res { ok: boolean; status: number; json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer>; headers: { get(name: string): string | null }; body?: unknown }
type Init = { method?: string; headers?: Record<string, string>; body?: string | Buffer; signal?: AbortSignal };
const doFetch = fetch as unknown as (url: string, init: Init) => Promise<Res>;

/**
 * Resumable-upload chunk: Google requires a multiple of 256 KiB for every chunk except the last.
 *
 * It starts at the phone's size, 1 MiB. It used to be 4 MiB with a fixed 60-second window, which asks for a sustained
 * 560 kbps before a single chunk can land: on a slower line no chunk ever finished, the card sat at 0% and the attempt
 * ended as the «تعذّر الاتصال بـ Google» warning while the internet was fine. 1 MiB fits inside 60 s at 140 kbps, and the
 * size grows only after a chunk proves the line carries more.
 */
export const UPLOAD_CHUNK = 1024 * 1024;
export const UPLOAD_CHUNK_MAX = 8 * 1024 * 1024;
export const UPLOAD_CHUNK_MIN = 256 * 1024;
/** Consecutive chunk failures accepted before the attempt stops and the next tick resumes from where Drive got to. */
export const UPLOAD_TRIES = 5;
/** A file this small may go up in one request when Google will not open a resumable session. */
export const MULTIPART_MAX = 4 * 1024 * 1024;
/**
 * A backup may use this much of the line: a share of the rate the line has already shown, and never more than a ceiling,
 * whichever is lower. The screens, the sync listener and the backup share one uplink, and a copy that owns it makes the
 * whole program feel like it is on a bad connection (his words: «زي ما يكون بيحمّل من الإنترنت كل مرة»). At 60% the copy
 * still finishes, and the rest of the program keeps answering. The ceiling stops a fast line being hammered as well.
 */
export const PACE_SHARE = 0.6;
export const PACE_MAX_BPS = 2 * 1024 * 1024;
/** How long to wait after a chunk of `bytes` that took `elapsedMs`, to hold the long-run rate at the target. */
export const paceDelayMs = (bytes: number, elapsedMs: number, bestBps: number, ceilingBps = PACE_MAX_BPS): number => {
  if (!(bytes > 0) || !(bestBps > 0) || !(ceilingBps > 0)) return 0;
  const target = Math.min(bestBps * PACE_SHARE, ceilingBps);
  return Math.max(0, Math.round((bytes / target) * 1000 - elapsedMs));
};
/** The slowest line worth waiting for: 16 KB/s (about 130 kbps). Every chunk gets three times the time that needs. */
const MIN_RATE_BPS = 16 * 1024;
const chunkWindow = (bytes: number): number => Math.max(120_000, Math.min(15 * 60_000, Math.ceil((bytes / MIN_RATE_BPS) * 1000 * 3)));
/** The last byte Google reports for a Range: bytes=0-N answer, or null when it sent none (nothing received). */
const rangeEnd = (range: string | null): number | null => {
  if (!range) return null;
  const i = range.lastIndexOf('-'); if (i < 0) return null;
  const n = Number(range.slice(i + 1).trim()); return Number.isFinite(n) ? n : null;
};
/** The resumable session a failed attempt left behind: same file name and size, so the bytes on Drive are still these bytes. */
interface UploadSession { url: string; name: string; size: number }
const readSession = (file: string, name: string, size: number): UploadSession | null => {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8')) as UploadSession;
    return s && typeof s.url === 'string' && /^https?:\/\//.test(s.url) && s.name === name && s.size === size ? s : null;
  } catch { return null; }
};
const writeSession = (file: string, s: UploadSession): void => { try { fs.writeFileSync(file, JSON.stringify(s)); } catch { /* losing it only costs a restart from zero */ } };
const removeSession = (file?: string): void => { if (file) try { fs.rmSync(file, { force: true }); } catch { /* ignore */ } };

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
/** The identity half of the SAME consent: one Google screen covers who he is and the backup folder, and the id_token it
 *  returns is what signs the queue in. No password is ever stored. */
export const IDENTITY_SCOPE = 'openid email profile';
export interface Endpoints { auth: string; token: string; revoke: string; api: string; upload: string }
export const GOOGLE: Endpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', revoke: 'https://oauth2.googleapis.com/revoke',
  api: 'https://www.googleapis.com/drive/v3', upload: 'https://www.googleapis.com/upload/drive/v3',
};
export interface GDriveOptions {
  clientId: string; clientSecret: string;
  /** Opens the consent page in the default browser. */
  openUrl: (url: string) => Promise<void> | void;
  endpoints?: Endpoints; timeoutMs?: number;
  /** Overrides the per-chunk window (tests). The shipped default grows with the chunk, from two minutes up. */
  uploadTimeoutMs?: number;
  /** Bytes per second the copy may use (0 = no pacing). Omitted: a share of the measured rate, capped at PACE_MAX_BPS. */
  paceBps?: number;
  /** Non-secret diagnostics only (step names, Google error codes, HTTP status). */
  log?: (message: string, extra?: Record<string, string | number>) => void;
}

const page = (ok: boolean, text: string): string =>
  `<!doctype html><meta charset="utf-8"><title>FixManager</title><body style="font-family:sans-serif;text-align:center;margin-top:15vh" dir="rtl"><h2>${ok ? '✅' : '⚠️'} ${text}</h2><p>${ok ? 'يمكنك إغلاق الصفحة والعودة إلى البرنامج.' : 'عد إلى البرنامج؛ ستجد السبب مكتوبًا في بطاقة النسخ الاحتياطي.'}</p></body>`;

/** Google's own error code from a failed response; never the whole body (it can echo request data). */
async function googleError(res: Res): Promise<{ code: string; reason: string }> {
  let code = '', reason = '';
  try {
    const j = (await res.json()) as { error?: unknown; error_description?: unknown };
    if (typeof j.error === 'string') code = j.error;
    else if (j.error && typeof j.error === 'object') {
      const e = j.error as { status?: unknown; errors?: { reason?: unknown }[] };
      code = typeof e.status === 'string' ? e.status : '';
      reason = typeof e.errors?.[0]?.reason === 'string' ? e.errors[0].reason : '';
    }
  } catch { /* not JSON */ }
  return { code: code.replace(/[^\w.-]/g, '').slice(0, 40), reason: reason.replace(/[^\w.-]/g, '').slice(0, 40) };
}

export class GoogleDrive implements CloudDrive {
  private readonly ep: Endpoints;
  private access: { token: string; until: number; refresh: string } | null = null;
  /** The id_token from the consent, if Google returned one. In memory only. */
  private identity: string | null = null;
  lastIdToken(): string | null { return this.identity; }
  /**
   * A fresh id_token from the refresh token he already granted, with no browser and no prompt: the original consent carried
   * `openid`, so a refresh grant returns an id_token as well as an access token. This is what lets the queue come back on
   * its own after the program restarts. Null when Google does not return one (the grant predates the identity scopes).
   */
  async idTokenFromRefresh(refresh: string): Promise<string | null> {
    const t = await this.tokenRequest({ refresh_token: refresh, grant_type: 'refresh_token' }, 'identity-refresh');
    this.access = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000, refresh };
    this.identity = t.id_token ?? null;
    this.log('identity-refresh', { got: t.id_token ? 'id_token' : 'no_id_token' });
    return this.identity;
  }
  constructor(private readonly o: GDriveOptions) { this.ep = o.endpoints ?? GOOGLE; }
  private log(m: string, e?: Record<string, string | number>): void { try { this.o.log?.(m, e); } catch { /* never throw from logging */ } }

  /**
   * One request with one timeout, and a failure that names what really happened. A timeout is NOT an offline machine:
   * it used to be reported as «تعذّر الاتصال بـ Google. تحقق من الإنترنت», which sent him looking at his internet while
   * the internet was working and the request had simply run out of its window.
   */
  private async send(url: string, init: Init, step: string, timeoutMs: number): Promise<Res> {
    try { return await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }); }
    catch (e) {
      const err = e as { name?: unknown; cause?: { code?: unknown } };
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      const c = err?.cause?.code;
      const detail = timedOut ? 'timeout' : typeof c === 'string' ? c.replace(/[^\w]/g, '').slice(0, 30) : 'fetch_failed';
      this.log(`${step}: ${timedOut ? 'timeout' : 'network error'}`, { detail, timeoutMs });
      throw cloudError(timedOut ? (step === 'upload' ? 'upload_timeout' : 'net_timeout') : 'network', detail);
    }
  }

  /** The retrying wrapper for the small calls (token, list, delete, download). Upload chunks go through send() directly,
   *  because a chunk that fails must be re-asked for its offset before anything is sent again. */
  private async call(url: string, init: Init, step: string, timeoutMs = 60_000): Promise<Res> {
    // Transient network failures (the startup fetch_failed while the network/token warms up)
    // retry with backoff on safe calls: reads and token refresh. Multipart one-shot upload is not retried.
    const retryable = step !== 'upload' || init.method === 'PUT';
    let last: CloudError | null = null;
    for (let attempt = 0; attempt < (retryable ? 3 : 1); attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, attempt * 1500));
      try { return await this.send(url, init, step, timeoutMs); } catch (e) { last = e instanceof CloudError ? e : cloudError('network'); }
    }
    throw last ?? cloudError('network');
  }

  /** Rejects early when the build's secret is missing or is clearly the Client ID pasted into the secret slot. Never logs the value. */
  private checkSecret(step: string): void {
    if (!this.o.clientSecret) { this.log(`${step}: no client secret in this build`); throw cloudError('no_secret'); }
    if (this.o.clientSecret.endsWith('.apps.googleusercontent.com')) { this.log(`${step}: build has the CLIENT ID where the client secret belongs`); throw cloudError('secret_is_client_id'); }
  }

  private async tokenRequest(params: Record<string, string>, step: string): Promise<{ access_token: string; expires_in: number; refresh_token?: string; scope?: string; id_token?: string }> {
    this.checkSecret(step);
    const res = await this.call(this.ep.token, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.o.clientId, client_secret: this.o.clientSecret, ...params }).toString(),
    }, step);
    if (!res.ok) {
      const g = await googleError(res);
      this.log(`${step}: token endpoint refused`, { http: res.status, google: g.code });
      const code = ['invalid_client', 'invalid_grant', 'redirect_uri_mismatch'].includes(g.code) ? g.code : `token_${res.status}`;
      throw cloudError(code, `HTTP ${res.status}${g.code ? ' ' + g.code : ''}`);
    }
    return (await res.json()) as { access_token: string; expires_in: number; refresh_token?: string; scope?: string; id_token?: string };
  }

  authorize(): Promise<string> {
    try { this.checkSecret('authorize'); } catch (e) { return Promise.reject(e); }
    const verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const state = crypto.randomBytes(24).toString('base64url');
    return new Promise<string>((resolve, reject) => {
      let done = false;
      const srv = http.createServer();
      const finish = (err: CloudError | null, token?: string): void => {
        if (done) return; done = true; clearTimeout(timer);
        setTimeout(() => srv.close(), 1500);       // let the answer page reach the browser first
        err ? reject(err) : resolve(token as string);
      };
      const timer = setTimeout(() => finish(cloudError('timeout')), this.o.timeoutMs ?? 5 * 60_000);
      srv.on('error', (e) => { this.log('authorize: loopback server error', { detail: String((e as { code?: unknown }).code ?? 'unknown') }); finish(cloudError('loopback')); });
      srv.on('request', (req, res) => {
        void (async () => {
          const url = new URL(req.url ?? '/', 'http://127.0.0.1');
          if (url.pathname !== '/') { res.writeHead(404).end(); return; }
          const html = (ok: boolean, t: string): void => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(ok, t)); };
          if (done) { html(false, 'انتهت العملية'); return; }
          const gErr = url.searchParams.get('error');
          if (gErr) { const c = gErr === 'access_denied' ? 'access_denied' : 'oauth_' + gErr.replace(/[^\w]/g, '').slice(0, 30); this.log('authorize: consent page returned an error', { google: c }); html(false, 'لم يتم الربط'); finish(cloudError(c, c)); return; }
          if (url.searchParams.get('state') !== state) { this.log('authorize: state mismatch'); html(false, 'رد غير متوقع'); finish(cloudError('state_mismatch')); return; }
          const code = url.searchParams.get('code');
          if (!code) { html(false, 'رد غير متوقع'); finish(cloudError('state_mismatch')); return; }
          try {
            const port = (srv.address() as AddressInfo).port;
            const t = await this.tokenRequest({ code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: `http://127.0.0.1:${port}` }, 'exchange');
            if (!t.refresh_token) { this.log('exchange: no refresh token in the answer'); throw cloudError('no_refresh_token'); }
            if (!(t.scope ?? '').split(' ').includes(DRIVE_SCOPE)) { this.log('exchange: drive.appdata not granted'); throw cloudError('insufficient_scope'); }
            this.access = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000, refresh: t.refresh_token };
            // the identity half of the consent: kept in memory for this session only, never written anywhere
            this.identity = t.id_token ?? null;
            this.log('exchange: ok');
            html(true, 'تم ربط حساب Google');      // the success page is shown ONLY after the exchange worked
            finish(null, t.refresh_token);
          } catch (e) {
            const ce = e instanceof CloudError ? e : cloudError('exchange_failed');
            html(false, 'تعذّر إكمال الربط'); finish(ce);
          }
        })();
      });
      srv.listen(0, '127.0.0.1', () => {
        const port = (srv.address() as AddressInfo).port;
        const q = new URLSearchParams({
          client_id: this.o.clientId, redirect_uri: `http://127.0.0.1:${port}`, response_type: 'code', scope: `${DRIVE_SCOPE} ${IDENTITY_SCOPE}`,
          code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent',
        });
        this.log('authorize: waiting for the browser', { port });
        Promise.resolve(this.o.openUrl(`${this.ep.auth}?${q.toString()}`)).catch(() => { this.log('authorize: could not open the browser'); finish(cloudError('loopback')); });
      });
    });
  }

  private async accessToken(refresh: string): Promise<string> {
    if (this.access && this.access.refresh === refresh && Date.now() < this.access.until) return this.access.token;
    const t = await this.tokenRequest({ refresh_token: refresh, grant_type: 'refresh_token' }, 'refresh');
    this.access = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000, refresh };
    return t.access_token;
  }

  private async api(refresh: string, url: string, init: Init, step: string): Promise<Res> {
    const tok = await this.accessToken(refresh);
    const res = await this.call(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${tok}` } }, step);
    if (res.ok) return res;
    throw await this.driveFailure(res, step);
  }

  /** Turns a refused Drive answer into our own short code. Never keeps the response body. */
  private async driveFailure(res: Res, step: string): Promise<CloudError> {
    const g = await googleError(res);
    this.log(`${step}: drive refused`, { http: res.status, google: g.code, reason: g.reason });
    if (res.status === 401) this.access = null;
    if (g.reason === 'accessNotConfigured' || g.reason === 'SERVICE_DISABLED' || g.code === 'SERVICE_DISABLED') return cloudError('api_disabled', `HTTP ${res.status} ${g.reason || g.code}`);
    if (g.reason === 'storageQuotaExceeded') return cloudError('quota', `HTTP ${res.status} ${g.reason}`);
    if (res.status === 403 && g.reason === 'insufficientPermissions') return cloudError('insufficient_scope', `HTTP ${res.status} ${g.reason}`);
    return cloudError(`drive_${res.status}`, `HTTP ${res.status}${g.reason || g.code ? ' ' + (g.reason || g.code) : ''}`);
  }

  /**
   * Uploads through a resumable session, in chunks, and CONTINUES a session a previous attempt left behind.
   *
   * The shape matters more than it looks. The first version asked for 4 MiB per request inside a fixed 60-second window
   * (a sustained 560 kbps before one chunk can land), threw the session away on every failure and started again at byte
   * 0, so a 77.6 MB copy on a line that stumbles could never finish and the card showed 0% until it died as «تعذّر
   * الاتصال». The phone's uploader has always done it the other way round: 1 MiB chunks, ask Google how much it already
   * holds after a dropped connection, continue from there. This is that behaviour, and the session URI is kept in a file
   * next to the backup so the retry fifteen minutes later resumes too, instead of packing and sending 77 MB again.
   */
  async upload(refresh: string, name: string, filePath: string, props: Record<string, string>, onProgress?: (p: { sent: number; total: number }) => void, opts?: { sessionFile?: string; paceBps?: number }): Promise<void> {
    const size = fs.statSync(filePath).size;
    const sessionFile = opts?.sessionFile;
    const meta = JSON.stringify({ name, parents: ['appDataFolder'], appProperties: props });
    const session = sessionFile ? readSession(sessionFile, name, size) : null;
    let url = session?.url ?? null;
    let offset = 0;
    if (url) {
      try {
        const p = await this.probe(url, size);
        if (p.done) { removeSession(sessionFile); return; }
        offset = p.offset;
        if (offset > 0) {
          this.log('upload: resuming an earlier session', { at: offset, of: size });
          try { onProgress?.({ sent: offset, total: size }); } catch { /* the card is gone: keep uploading */ }
        }
      } catch (e) {
        if ((e as CloudError).code !== 'session_lost') throw e;
        this.log('upload: the earlier session is gone, opening a new one');
        url = null;
      }
    }
    if (!url) {
      try { url = await this.startSession(refresh, meta, size); }
      catch (e) {
        // A one-request upload holds the whole file in memory, shows no progress and has a single timeout: it only ever
        // suits a small file. At 77.6 MB it needed 10 Mbps upstream to fit in a minute, so it could only fail.
        if ((e as CloudError).code !== 'upload_no_session' || size > MULTIPART_MAX) throw e;
        this.log('upload-init: no resumable session, one-request upload for a small file');
        await this.uploadMultipart(await this.accessToken(refresh), meta, filePath);
        return;
      }
      if (sessionFile) writeSession(sessionFile, { url, name, size });
    }
    const fd = fs.openSync(filePath, 'r');
    let chunk = UPLOAD_CHUNK;
    let failures = 0;
    // The best rate this attempt has seen. Pacing is relative to it, so a slow line is shared rather than owned, and a
    // fast line is capped: either way the copy leaves most of the connection to the screens and the sync.
    let bestRate = 0;
    const pace = opts?.paceBps ?? this.o.paceBps;
    try {
      while (offset < size) {
        const n = Math.min(chunk, size - offset);
        const buf = Buffer.allocUnsafe(n);
        fs.readSync(fd, buf, 0, n, offset);
        const started = Date.now();
        try {
          const res = await this.putChunk(url, buf, offset, n, size);
          if (res.ok) offset = size;                                             // the last chunk landed: Drive keeps the file
          else if (res.status === 308) {
            const ack = rangeEnd(res.headers.get('range'));
            offset = ack === null ? offset + n : ack + 1;                        // Drive's own count, never ours
            if (offset > size) throw cloudError('upload_incomplete', `range ${offset}/${size}`);
          } else if (res.status === 401) { this.access = null; throw cloudError('token_401'); }
          else throw await this.driveFailure(res, 'upload');
          const ms = Math.max(Date.now() - started, 1);
          const rate = (n * 1000) / ms;
          if (rate > bestRate) bestRate = rate;
          if (rate > 512 * 1024 && chunk < UPLOAD_CHUNK_MAX) chunk = Math.min(UPLOAD_CHUNK_MAX, chunk * 2);
          failures = 0;
          if (sessionFile) writeSession(sessionFile, { url, name, size });
          try { onProgress?.({ sent: offset, total: size }); } catch { /* the card is gone: keep uploading */ }
          if (pace !== 0) {                                                     // hold back the part of the line the rest of the program needs
            const wait = paceDelayMs(n, ms, bestRate, pace && pace > 0 ? pace : PACE_MAX_BPS);
            if (wait > 0) await new Promise((r) => setTimeout(r, wait));
          }
        } catch (e) {
          const ce = e instanceof CloudError ? e : cloudError('upload_incomplete');
          if (ce.code.startsWith('drive_') || ce.code === 'quota' || ce.code === 'api_disabled' || ce.code === 'insufficient_scope' || ce.code === 'upload_incomplete') throw ce;
          failures += 1;
          this.log('upload: chunk failed', { at: offset, code: ce.code, attempt: failures, chunk: n });
          if (failures > UPLOAD_TRIES) throw ce;
          chunk = Math.max(UPLOAD_CHUNK_MIN, Math.floor(chunk / 2));              // the line is slower than the last chunk suggested
          await new Promise((r) => setTimeout(r, Math.min(1500 * failures, 6000)));
          // A chunk that timed out may have arrived whole. Ask Google what it holds before sending those bytes again.
          try {
            const p = await this.probe(url, size);
            if (p.done) { offset = size; break; }
            offset = p.offset;
          } catch (pe) {
            if ((pe as CloudError).code !== 'session_lost' || failures >= 2) throw ce;
            url = await this.startSession(refresh, meta, size); offset = 0;
            if (sessionFile) writeSession(sessionFile, { url, name, size });
          }
        }
      }
    } finally { fs.closeSync(fd); }
    removeSession(sessionFile);
  }

  /** Opens a resumable session and returns its URI. */
  private async startSession(refresh: string, meta: string, size: number): Promise<string> {
    const tok = await this.accessToken(refresh);
    const res = await this.call(`${this.ep.upload}/files?uploadType=resumable&fields=id`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'application/octet-stream', 'x-upload-content-length': String(size) },
      body: meta,
    }, 'upload-init');
    const location = res.ok ? res.headers.get('location') : null;
    if (location) return location;
    if (!res.ok) throw await this.driveFailure(res, 'upload-init');
    throw cloudError('upload_no_session');
  }

  /**
   * What Google already holds for a session: `offset` = the next byte to send, `done` = the file is complete. Called with
   * no body and `Content-Range: bytes *` + `/size`, which is Google's own way of asking. A session Google forgot (404/410)
   * is reported as session_lost, never as a network failure.
   */
  private async probe(url: string, size: number): Promise<{ offset: number; done: boolean }> {
    const res = await this.send(url, { method: 'PUT', headers: { 'content-range': `bytes */${size}` }, body: Buffer.alloc(0) }, 'upload-probe', this.o.uploadTimeoutMs ?? 60_000);
    if (res.ok) return { offset: size, done: true };
    if (res.status === 308) { const end = rangeEnd(res.headers.get('range')); return { offset: end === null ? 0 : end + 1, done: false }; }
    if (res.status === 404 || res.status === 410) throw cloudError('session_lost');
    throw await this.driveFailure(res, 'upload-probe');
  }

  /** One chunk, one window sized for a slow line. The session URI is called WITHOUT an Authorization header (Google rejects one there). */
  private async putChunk(url: string, body: Buffer, start: number, n: number, total: number): Promise<Res> {
    const window = this.o.uploadTimeoutMs ?? chunkWindow(n);
    return this.send(url, { method: 'PUT', headers: { 'content-range': `bytes ${start}-${start + n - 1}/${total}`, 'content-type': 'application/octet-stream' }, body }, 'upload', window);
  }

  /** One multipart request with the whole file. Only for a small file (see MULTIPART_MAX): no progress, one timeout. */
  private async uploadMultipart(tok: string, meta: string, filePath: string): Promise<void> {
    const boundary = `fm${crypto.randomBytes(12).toString('hex')}`;
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`),
      fs.readFileSync(filePath), Buffer.from(`\r\n--${boundary}--`),
    ]);
    const res = await this.send(`${this.ep.upload}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': `multipart/related; boundary=${boundary}` }, body }, 'upload', chunkWindow(body.length));
    if (!res.ok) throw await this.driveFailure(res, 'upload');
  }

  async list(refresh: string): Promise<CloudFile[]> {
    const out: CloudFile[] = []; let pageToken = '';
    do {
      const q = new URLSearchParams({ spaces: 'appDataFolder', pageSize: '100', fields: 'nextPageToken,files(id,name,createdTime,size,appProperties)', ...(pageToken ? { pageToken } : {}) });
      const j = (await (await this.api(refresh, `${this.ep.api}/files?${q.toString()}`, { method: 'GET' }, 'list')).json()) as { files?: { id: string; name: string; createdTime?: string; size?: string; appProperties?: Record<string, string> }[]; nextPageToken?: string };
      for (const f of j.files ?? []) out.push({ id: f.id, name: f.name, createdTime: f.createdTime ?? '', size: Number(f.size ?? 0), appProperties: f.appProperties ?? {} });
      pageToken = j.nextPageToken ?? '';
    } while (pageToken);
    return out;
  }

  /** Downloads a Drive file (or just a byte range of it) into destPath. Read-only: nothing on Drive is changed. */
  async download(refresh: string, id: string, destPath: string, range?: { start: number; end: number }, onProgress?: (p: { sent: number; total: number }) => void): Promise<void> {
    const tok = await this.accessToken(refresh);
    const res = await this.call(`${this.ep.api}/files/${encodeURIComponent(id)}?alt=media`, {
      method: 'GET',
      headers: { authorization: `Bearer ${tok}`, ...(range ? { range: `bytes=${range.start}-${range.end}` } : {}) },
    }, 'download', 5 * 60_000);                                     // a backup can be large: give it more than the default minute
    if (!res.ok) throw await this.driveFailure(res, 'download');
    // Streamed to a temp file next to destPath, then renamed: a big backup is never held in memory, and a cut connection leaves no half file at destPath.
    const part = `${destPath}.part`;
    try {
      if (res.body) {
        const total = Number(res.headers.get('content-length') ?? 0); let sent = 0;
        const src = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
        src.on('data', (c: Buffer) => { sent += c.length; if (total > 0) { try { onProgress?.({ sent: Math.min(sent, total), total }); } catch { /* the card is gone */ } } });
        await pipeline(src, fs.createWriteStream(part));
      }
      else fs.writeFileSync(part, Buffer.from(await res.arrayBuffer()));
      fs.renameSync(part, destPath);
    } catch (e) {
      try { fs.rmSync(part, { force: true }); } catch { /* best effort */ }
      throw e instanceof CloudError ? e : cloudError('network', e instanceof Error ? e.message.slice(0, 60) : undefined);
    }
  }

  async remove(refresh: string, id: string): Promise<void> {
    await this.api(refresh, `${this.ep.api}/files/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'delete');
  }

  async revoke(refresh: string): Promise<void> {
    try { await this.call(`${this.ep.revoke}?token=${encodeURIComponent(refresh)}`, { method: 'POST' }, 'revoke'); } catch { /* disconnecting must work offline too */ }
    this.access = null;
  }
}
