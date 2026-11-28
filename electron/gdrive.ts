import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { AuthRevokedError, type DriveFile, type DrivePort } from '../backend/src/modules/settings/cloudBackup.service';
import type { FileCloudSecrets } from './cloud-secrets';

/** Injected by scripts/build-main.mjs at build time from a file / env var OUTSIDE the repo. Empty = feature off. */
declare const __GOOGLE_CLIENT_SECRET__: string;

/** Public: this identifies the app, it is not a secret. Desktop-app OAuth client of Google Cloud project fixmanager-516019. */
export const GOOGLE_CLIENT_ID = '475119961159-fnbo20ek1i3i8k2pf45fc822m2emf747.apps.googleusercontent.com';
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

const b64url = (b: Buffer): string => b.toString('base64url');
const clientSecret = (): string => (typeof __GOOGLE_CLIENT_SECRET__ === 'string' ? __GOOGLE_CLIENT_SECRET__ : '');

type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string | Buffer; signal?: AbortSignal }) => Promise<Response>;

/** Google Drive (appDataFolder) over plain HTTPS from the main process. OAuth for Desktop apps: auth code + PKCE + loopback redirect. */
export class GoogleDrive implements DrivePort {
  private access: { token: string; until: number } | null = null;
  constructor(private readonly secrets: FileCloudSecrets, private readonly openExternal: (url: string) => Promise<void>, private readonly fetchFn: FetchLike) {}

  get configured(): boolean { return clientSecret().length > 0; }
  isConnected(): boolean { return !!this.secrets.get('refreshToken'); }

  async connect(): Promise<void> {
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    const { code, redirect } = await this.waitForCode(state, challenge);
    const r = await this.fetchFn(TOKEN_URL, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: GOOGLE_CLIENT_ID, client_secret: clientSecret(), code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect }).toString(),
    });
    const j = (await r.json()) as { refresh_token?: string; access_token?: string; expires_in?: number; error?: string };
    if (!r.ok || !j.refresh_token) throw new Error(`Google refused the sign-in (${j.error ?? r.status})`);
    this.secrets.set('refreshToken', j.refresh_token);
    if (j.access_token) this.access = { token: j.access_token, until: Date.now() + (j.expires_in ?? 3600) * 1000 - 60_000 };
  }

  /** Temporary server on 127.0.0.1 (random port) that receives Google's redirect once, then closes. 5 minutes max. */
  private waitForCode(state: string, challenge: string): Promise<{ code: string; redirect: string }> {
    return new Promise((resolve, reject) => {
      const srv = http.createServer();
      const done = (fn: () => void): void => { clearTimeout(t); srv.close(); fn(); };
      const t = setTimeout(() => done(() => reject(new Error('انتهت مهلة تسجيل الدخول'))), 5 * 60_000);
      srv.on('request', (req, res) => {
        const u = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (u.pathname !== '/oauth2callback') { res.writeHead(404).end(); return; }
        const err = u.searchParams.get('error'); const code = u.searchParams.get('code');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        const good = !err && !!code && u.searchParams.get('state') === state;
        res.end(`<html dir="rtl"><body style="font-family:sans-serif;text-align:center;padding:48px">${good ? 'تم الربط. تقدر تقفل الصفحة وترجع للبرنامج.' : 'لم يتم الربط. ارجع للبرنامج وحاول تاني.'}</body></html>`);
        const redirect = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/oauth2callback`;
        done(() => (good ? resolve({ code: code!, redirect }) : reject(new Error(err ? `تم رفض الإذن (${err})` : 'استجابة غير صالحة'))));
      });
      srv.on('error', (e) => done(() => reject(e)));
      srv.listen(0, '127.0.0.1', () => {
        const redirect = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/oauth2callback`;
        const q = new URLSearchParams({ client_id: GOOGLE_CLIENT_ID, redirect_uri: redirect, response_type: 'code', scope: SCOPE, code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent' });
        this.openExternal(`${AUTH_URL}?${q.toString()}`).catch((e) => done(() => reject(e)));
      });
    });
  }

  async disconnect(): Promise<void> {
    const rt = this.secrets.get('refreshToken');
    this.access = null;
    try {
      if (rt) await this.fetchFn(REVOKE_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: rt }).toString(), signal: AbortSignal.timeout(15_000) });
    } finally { this.secrets.del('refreshToken'); }          // forget locally even if Google could not be reached
  }

  private async token(): Promise<string> {
    if (this.access && Date.now() < this.access.until) return this.access.token;
    const rt = this.secrets.get('refreshToken');
    if (!rt) throw new AuthRevokedError('غير مربوط');
    const r = await this.fetchFn(TOKEN_URL, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(20_000),
      body: new URLSearchParams({ client_id: GOOGLE_CLIENT_ID, client_secret: clientSecret(), refresh_token: rt, grant_type: 'refresh_token' }).toString(),
    });
    const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (j.error === 'invalid_grant') { this.access = null; throw new AuthRevokedError(); }   // revoked / expired: consent again, nothing is disconnected
    if (!r.ok || !j.access_token) throw new Error(`تعذّر تجديد الإذن (${j.error ?? r.status})`);
    this.access = { token: j.access_token, until: Date.now() + (j.expires_in ?? 3600) * 1000 - 60_000 };
    return this.access.token;
  }

  private async api(url: string, init: Parameters<FetchLike>[1] = {}): Promise<Response> {
    const r = await this.fetchFn(url, { ...init, headers: { ...(init.headers ?? {}), authorization: `Bearer ${await this.token()}` } });
    if (r.status === 401) { this.access = null; throw new AuthRevokedError(); }
    if (!r.ok) throw new Error(`Google Drive error ${r.status}`);
    return r;
  }

  async list(): Promise<DriveFile[]> {
    const out: DriveFile[] = []; let page = '';
    do {
      const q = new URLSearchParams({
        spaces: 'appDataFolder', pageSize: '100', fields: 'nextPageToken, files(id,name,createdTime,appProperties)',
        q: "appProperties has { key='app' and value='fixmanager' } and appProperties has { key='platform' and value='pc' } and trashed = false",
      });
      if (page) q.set('pageToken', page);
      const j = (await (await this.api(`${API}/files?${q.toString()}`, { signal: AbortSignal.timeout(30_000) })).json()) as { files?: DriveFile[]; nextPageToken?: string };
      out.push(...(j.files ?? [])); page = j.nextPageToken ?? '';
    } while (page);
    return out;
  }

  async upload(name: string, filePath: string, props: Record<string, string>): Promise<DriveFile> {
    const start = await this.api(`${UPLOAD}/files?uploadType=resumable&fields=id,name,createdTime,appProperties`, {
      method: 'POST', headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'application/octet-stream' },
      body: JSON.stringify({ name, parents: ['appDataFolder'], appProperties: props }), signal: AbortSignal.timeout(30_000),
    });
    const loc = start.headers.get('location');
    if (!loc) throw new Error('Google Drive did not return an upload address');
    const body = fs.readFileSync(filePath);
    const r = await this.fetchFn(loc, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body, signal: AbortSignal.timeout(10 * 60_000) });
    if (!r.ok) throw new Error(`Google Drive upload failed ${r.status}`);
    return (await r.json()) as DriveFile;
  }

  async remove(id: string): Promise<void> {
    await this.api(`${API}/files/${encodeURIComponent(id)}`, { method: 'DELETE', signal: AbortSignal.timeout(30_000) });
  }
}
