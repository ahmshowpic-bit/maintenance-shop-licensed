import axios, { AxiosError, type AxiosRequestConfig } from 'axios';
import type { ApiErr, ApiMeta, ApiOk } from '@shared/types/common';
import { getRuntime } from './runtime';

/** Every failure the UI sees is an ApiError: the server's {code,message,details}, or NETWORK_ERROR when it can't be reached. */
export class ApiError extends Error {
  constructor(public readonly code: string, message: string, public readonly status: number, public readonly details?: unknown) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Who is using the program (set at the lock screen). The server checks it on every request: the lock, the technician limits, the activity log. */
let actorToken = '';
export const setActorToken = (t: string): void => { actorToken = t; };
const sessionLostListeners = new Set<() => void>();
/** Called when the server says the session is gone (program restarted, PIN changed, technician switched off): show the lock screen. */
export function onSessionLost(fn: () => void): () => void {
  sessionLostListeners.add(fn);
  return () => { sessionLostListeners.delete(fn); };
}

const http = axios.create({ timeout: 20_000 });
http.interceptors.request.use((cfg) => {
  const rt = getRuntime();
  cfg.baseURL = rt.apiBaseUrl;
  cfg.headers.set('Authorization', `Bearer ${rt.apiToken}`);
  if (actorToken) cfg.headers.set('x-actor', actorToken);
  return cfg;
});

export interface ApiResult<T> { data: T; meta: ApiMeta }

/** Lets other parts of the app react to a successful save (e.g. the reward sounds) without touching any call site. */
export type WriteListener = (method: string, url: string, body: unknown) => void;
const writeListeners = new Set<WriteListener>();
export function onWriteSuccess(fn: WriteListener): () => void {
  writeListeners.add(fn);
  return () => { writeListeners.delete(fn); };
}

/**
 * The window can ask before the program has finished settling — a launch, an update, a machine busy with its own
 * antivirus scan. A request that got NO answer at all is retried while that is still plausible, instead of being shown
 * to the owner as «the program cannot reach its own service».
 *
 * Two limits make this safe rather than optimistic:
 *  - only reads are retried. A write may already have committed, and repeating it would double a payment.
 *  - only until the first answer of this session. Once the program has answered anything, a lost connection is real and
 *    is reported at once, with its own message from the server when the server is the one that answered.
 */
const SETTLE_RETRY_DELAYS = [250, 1_000, 3_000, 8_000];
let answeredOnce = false;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Unwraps the { success, data, meta } envelope; throws ApiError otherwise. */
export async function request<T>(config: AxiosRequestConfig): Promise<ApiResult<T>> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const res = await http.request<ApiOk<T>>(config);
      answeredOnce = true;
      const method = (config.method ?? 'GET').toUpperCase();
      if (method !== 'GET') for (const fn of writeListeners) { try { fn(method, config.url ?? '', config.data); } catch { /* a listener must never break a save */ } }
      return { data: res.data.data, meta: res.data.meta ?? {} };
    } catch (e) {
      if (e instanceof AxiosError) {
        const body = e.response?.data as Partial<ApiErr> | undefined;
        if (body?.error) {
          const err = new ApiError(body.error.code, body.error.message, e.response!.status, body.error.details);
          if (err.status === 401 && (err.details as { reason?: string } | undefined)?.reason === 'session') { actorToken = ''; for (const fn of sessionLostListeners) fn(); }
          throw err;
        }
        const method = (config.method ?? 'GET').toUpperCase();
        if (!answeredOnce && method === 'GET' && attempt < SETTLE_RETRY_DELAYS.length) {
          await sleep(SETTLE_RETRY_DELAYS[attempt] ?? SETTLE_RETRY_DELAYS[SETTLE_RETRY_DELAYS.length - 1] ?? 8_000);
          continue;
        }
        throw new ApiError('NETWORK_ERROR', 'تعذّر الاتصال بخدمة البرنامج المحلية. أعد تشغيل البرنامج.', 0);
      }
      throw e;
    }
  }
}

/** Error body of a failed blob/raw request (the server still answers with the JSON envelope). */
async function toApiError(e: unknown): Promise<never> {
  if (e instanceof AxiosError) {
    let body = e.response?.data as unknown;
    if (body instanceof Blob) { try { body = JSON.parse(await body.text()); } catch { body = undefined; } }
    const err = (body as Partial<ApiErr> | undefined)?.error;
    if (err) throw new ApiError(err.code, err.message, e.response!.status, err.details);
    throw new ApiError('NETWORK_ERROR', 'تعذّر الاتصال بخدمة البرنامج المحلية. أعد تشغيل البرنامج.', 0);
  }
  throw e;
}

/** Downloads a file from the API (the session token is sent) and hands it to the browser's save dialog. */
export async function downloadFile(url: string, filename: string): Promise<void> {
  try {
    const res = await http.get<Blob>(url, { responseType: 'blob', timeout: 0 });
    const href = URL.createObjectURL(res.data);
    const a = Object.assign(document.createElement('a'), { href, download: filename });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 2000);
  } catch (e) { return toApiError(e); }
}

/** Sends a file's raw bytes as the request body (used to import a backup). */
export async function uploadRaw<T>(url: string, file: Blob): Promise<T> {
  try {
    const res = await http.post<ApiOk<T>>(url, file, { headers: { 'Content-Type': 'application/octet-stream' }, timeout: 0, maxBodyLength: Infinity });
    return res.data.data;
  } catch (e) { return toApiError(e); }
}
