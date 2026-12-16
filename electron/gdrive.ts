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

/** Resumable-upload chunk: Google requires a multiple of 256 KiB for every chunk except the last. 4 MiB = 16 x 256 KiB. */
export const UPLOAD_CHUNK = 4 * 1024 * 1024;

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
  /** Non-secret diagnostics only (step names, Google error codes, HTTP status). */
  log?: (message: string, extra?: Record<string, string | number>) => void;
}

const page = (ok: boolean, text: string): string =>
  `<!doctype html><meta charset="utf-8"><title>FixManager</title><body style="font-family:sans-serif;text-align:center;margin-top:15vh" dir="rtl"><h2>${ok ? '✅' : '⚠️'} ${text}</h2><p>${ok ? 'تقدر تقفل الصفحة وترجع للبرنامج.' : 'ارجع للبرنامج، هتلاقي السبب مكتوب في كارت النسخ الاحتياطي.'}</p></body>`;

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
    this.identity = t.id_token ?? null;
    this.log('identity-refresh', { got: t.id_token ? 'id_token' : 'no_id_token' });
    return this.identity;
  }
  constructor(private readonly o: GDriveOptions) { this.ep = o.endpoints ?? GOOGLE; }
  private log(m: string, e?: Record<string, string | number>): void { try { this.o.log?.(m, e); } catch { /* never throw from logging */ } }

  private async call(url: string, init: Init, step: string, timeoutMs = 60_000): Promise<Res> {
    try { return await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }); } catch (e) {
      const c = (e as { cause?: { code?: unknown } }).cause?.code;
      const detail = typeof c === 'string' ? c.replace(/[^\w]/g, '').slice(0, 30) : 'fetch_failed';
      this.log(`${step}: network error`, { detail });
      throw cloudError('network', detail);
    }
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
            html(true, 'تم ربط Google Drive');      // the success page is shown ONLY after the exchange worked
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
   * Uploads through a resumable session in 4 MiB chunks (Google wants a multiple of 256 KiB; fewer round trips on a slow line), so the card can show a real percentage.
   * If Google does not open a session, the proven one-request multipart upload is used instead (no percentage).
   * The session URL is called WITHOUT an Authorization header (Google rejects it there); only the metadata call is signed.
   */
  async upload(refresh: string, name: string, filePath: string, props: Record<string, string>, onProgress?: (p: { sent: number; total: number }) => void): Promise<void> {
    const size = fs.statSync(filePath).size;
    const tok = await this.accessToken(refresh);
    const meta = JSON.stringify({ name, parents: ['appDataFolder'], appProperties: props });
    const init = await this.call(`${this.ep.upload}/files?uploadType=resumable&fields=id`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'application/octet-stream', 'x-upload-content-length': String(size) },
      body: meta,
    }, 'upload-init');
    const location = init.ok ? init.headers.get('location') : null;
    if (!location) {
      if (!init.ok && (init.status === 401 || init.status === 403)) throw await this.driveFailure(init, 'upload-init');
      if (!init.ok) this.log('upload-init: resumable session refused, using one-request upload', { http: init.status });
      else this.log('upload-init: no session URL in the answer, using one-request upload');
      await this.uploadMultipart(tok, meta, filePath);
      return;
    }
    const CHUNK = UPLOAD_CHUNK;
    const fd = fs.openSync(filePath, 'r');
    try {
      let pos = 0;
      if (size === 0) {
        const empty = await this.call(location, { method: 'PUT', headers: { 'content-range': 'bytes */0' }, body: Buffer.alloc(0) }, 'upload');
        if (!empty.ok) throw await this.driveFailure(empty, 'upload');
        return;
      }
      do {
        const n = Math.min(CHUNK, size - pos);
        const buf = Buffer.allocUnsafe(Math.max(n, 0));
        if (n > 0) fs.readSync(fd, buf, 0, n, pos);
        const res = await this.call(location, {
          method: 'PUT',
          headers: { 'content-range': `bytes ${pos}-${pos + n - 1}/${size}`, 'content-type': 'application/octet-stream' },
          body: buf,
        }, 'upload');
        pos += n;
        if (res.status === 308) {                                  // resume-incomplete: more chunks expected
          if (pos >= size) throw cloudError('upload_incomplete', `HTTP 308 at ${size} bytes`);
        } else if (!res.ok) throw await this.driveFailure(res, 'upload');
        try { onProgress?.({ sent: pos, total: size }); } catch { /* the card is gone: keep uploading */ }
      } while (pos < size);
    } finally { fs.closeSync(fd); }
  }

  /** One multipart request with the whole file. Proven path; used when a resumable session cannot be opened. */
  private async uploadMultipart(tok: string, meta: string, filePath: string): Promise<void> {
    const boundary = `fm${crypto.randomBytes(12).toString('hex')}`;
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`),
      fs.readFileSync(filePath), Buffer.from(`\r\n--${boundary}--`),
    ]);
    const res = await this.call(`${this.ep.upload}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': `multipart/related; boundary=${boundary}` }, body }, 'upload');
    if (!res.ok) throw await this.driveFailure(res, 'upload');
  }

  /**
   * The sync folder: ONE file per name, replaced in place, so both devices always find the same file instead of a growing
   * pile of copies. Backups never overwrite; these do. Content is the packet JSON as it was written.
   */
  async readText(refresh: string, name: string): Promise<string | null> {
    const found = (await this.list(refresh)).find((f) => f.name === name);
    if (!found) return null;
    const tok = await this.accessToken(refresh);
    const res = await this.call(`${this.ep.api}/files/${encodeURIComponent(found.id)}?alt=media`, { method: 'GET', headers: { authorization: `Bearer ${tok}` } }, 'sync-read');
    if (!res.ok) throw await this.driveFailure(res, 'sync-read');
    return Buffer.from(await res.arrayBuffer()).toString('utf8');
  }

  async writeText(refresh: string, name: string, body: string, props: Record<string, string>): Promise<void> {
    const tok = await this.accessToken(refresh);
    const bytes = Buffer.from(body, 'utf8');
    const found = (await this.list(refresh)).find((f) => f.name === name);
    if (found) {
      const res = await this.call(`${this.ep.upload}/files/${encodeURIComponent(found.id)}?uploadType=media&fields=id`, {
        method: 'PATCH', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json; charset=UTF-8' }, body: bytes,
      }, 'sync-write');
      if (!res.ok) throw await this.driveFailure(res, 'sync-write');
      return;
    }
    const boundary = `fm${crypto.randomBytes(12).toString('hex')}`;
    const meta = JSON.stringify({ name, parents: ['appDataFolder'], appProperties: props });
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`),
      bytes, Buffer.from(`\r\n--${boundary}--`),
    ]);
    const res = await this.call(`${this.ep.upload}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': `multipart/related; boundary=${boundary}` }, body: payload }, 'sync-write');
    if (!res.ok) throw await this.driveFailure(res, 'sync-write');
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
