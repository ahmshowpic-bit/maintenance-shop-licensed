import axios, { AxiosError, type AxiosRequestConfig } from 'axios';
import type { ApiErr, ApiMeta, ApiOk } from '@shared/types/common';
import { getRuntime } from './runtime';

/** Every failure the UI sees is an ApiError: the server's {code,message,details}, or NETWORK_ERROR when it can't be reached. */
export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly details?: unknown,
    /** True when the request never reached this machine's own service while the program had not answered anything yet:
     *  a program that is still starting, not a program that is broken. The UI must not shout «أعد تشغيل البرنامج» for it. */
    public readonly serviceStarting?: boolean,
  ) {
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
// How long the window keeps trying before it says anything: a program that is still opening its database, running a
// migration or waking a slow disk answers a second or two late, and the owner must never be told to restart it for that.
let retryDelays = [250, 500, 1_000, 2_000, 4_000, 8_000, 8_000, 8_000];
/** How long the window waits for its own service in total before it says anything (about 32 seconds). */
export const settleBudgetMs = (): number => retryDelays.reduce((a, b) => a + b, 0);
/** The proof shortens the wait so it can exercise the give-up path without sitting through it; nothing else calls this. */
export const setSettleRetryDelays = (d: number[]): void => { retryDelays = d.slice(); };
let answeredOnce = false;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** A failure where the request provably never reached the local service: nothing was sent, so repeating it cannot double
 *  a payment. A timeout is NOT in this list — the server may have committed and only the answer was lost. */
export const neverReached = (e: unknown): boolean => {
  if (!(e instanceof AxiosError) || e.response) return false;
  const code = String((e as { code?: unknown }).code ?? '');
  return code === 'ECONNREFUSED' || code === 'ERR_CONNECTION_REFUSED' || code === 'ECONNRESET'
    || code === 'ERR_CONNECTION_RESET' || code === 'ERR_NETWORK' || code === 'EAI_AGAIN';
};

/** Should this attempt be repeated instead of shown? Exported so the proof can ask it the same question the client does. */
export const shouldWaitAndRetry = (o: { neverReached: boolean; answeredOnce: boolean; method: string; attempt: number }): boolean => {
  if (o.attempt >= retryDelays.length) return false;
  // never sent: safe for a read and for a write alike
  if (o.neverReached) return true;
  // sent but unanswered: only a read, and only while this program has never answered anything this session
  return !o.answeredOnce && o.method === 'GET';
};

/** One plain line in the program's own log when a request to its own service fails, so the log can name the reason. */
const logProblem = (o: { method: string; url: string; ms: number; code: string; neverReached: boolean; answeredOnce: boolean; timeout: boolean }): void => {
  try {
    const shell = (window as unknown as { shopShell?: { logProblem?: (m: string) => Promise<unknown> } }).shopShell;
    void shell?.logProblem?.(`request to the local service failed: ${o.method} ${o.url} after ${o.ms}ms `
      + `(${o.timeout ? 'no answer in time' : o.neverReached ? 'never reached the service' : 'connection lost'}, ${o.code || 'no code'})`
      + `${o.answeredOnce ? '' : ' — the program had not answered anything yet this session'}`);
  } catch { /* logging must never break a request */ }
};

/** Unwraps the { success, data, meta } envelope; throws ApiError otherwise. */
export async function request<T>(config: AxiosRequestConfig): Promise<ApiResult<T>> {
  for (let attempt = 0; ; attempt += 1) {
    const startedAt = Date.now();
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
        // The program answers its own window from this machine only. A request that never got there is the program
        // still starting, not a broken program: wait for it instead of telling the owner to restart it.
        if (shouldWaitAndRetry({ neverReached: neverReached(e), answeredOnce, method, attempt })) {
          await sleep(retryDelays[attempt] ?? 8_000);
          continue;
        }
        const code = String((e as { code?: unknown }).code ?? '');
        logProblem({ method, url: config.url ?? '', ms: Date.now() - startedAt, code,
          neverReached: neverReached(e), answeredOnce, timeout: code === 'ECONNABORTED' || code === 'ETIMEDOUT' });
        throw new ApiError('NETWORK_ERROR', 'تعذّر الاتصال بخدمة البرنامج المحلية. أعد تشغيل البرنامج.', 0, undefined, !answeredOnce);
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
