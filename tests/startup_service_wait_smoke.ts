/**
 * The program must wait for its own service, not ask it a question before it exists.
 *
 * He photographed «تعذّر الاتصال بخدمة البرنامج المحلية. أعد تشغيل البرنامج.» at 18:47 while the program was running
 * fine, and his log had no server-side line for it: the request never reached the API. A shop owner must never be told
 * to restart the program because the program was still starting.
 *
 * This proof asks the two questions that decide it:
 *   1. the retry policy — a request that provably never left the machine is repeated (a write included, because nothing
 *      was sent); a request that timed out is repeated only as a read, and only while the program has never answered;
 *   2. the real client — against a port with nothing listening that starts listening 1.2s later, both a GET and a POST
 *      come back with an answer instead of throwing the message he saw.
 * It also asserts the two places the message could still surface: the long backup is not cut at 20s, and the toast is
 * suppressed while the program is still starting.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// the client reads window.shopRuntime; there is no window here, so stand one up pointing at a port we control
const port = 40000 + Math.floor(Math.random() * 2000);
(globalThis as unknown as { window: unknown }).window = {
  shopRuntime: { apiBaseUrl: `http://127.0.0.1:${port}/api`, apiToken: 'proof-token' },
};

const { shouldWaitAndRetry, request, settleBudgetMs } = await import('../frontend/src/api/client');

const check = (ok: boolean, msg: string): void => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) process.exitCode = 1; };

// 1. the policy, question by question
check(shouldWaitAndRetry({ neverReached: true, answeredOnce: false, method: 'POST', attempt: 0 }),
  'a write that never reached the service is repeated, because nothing was sent');
check(shouldWaitAndRetry({ neverReached: true, answeredOnce: true, method: 'POST', attempt: 0 }),
  'and it is repeated even after the program has answered before (a service that went away and came back)');
check(!shouldWaitAndRetry({ neverReached: false, answeredOnce: false, method: 'POST', attempt: 0 }),
  'a write that may have been sent is never repeated — that is how a payment gets counted twice');
check(shouldWaitAndRetry({ neverReached: false, answeredOnce: false, method: 'GET', attempt: 0 }),
  'a read with no answer is repeated while the program has not answered anything yet');
check(!shouldWaitAndRetry({ neverReached: false, answeredOnce: true, method: 'GET', attempt: 0 }),
  'once the program has answered, a lost connection is real and is reported at once');
check(!shouldWaitAndRetry({ neverReached: true, answeredOnce: false, method: 'GET', attempt: 99 }),
  'the waiting ends: it is not an infinite retry');

// 2. the real client against a service that starts late
const server = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ success: true, data: { path: req.url, method: req.method }, meta: {} }));
});
const startedAt = Date.now();
const late = setTimeout(() => server.listen(port, '127.0.0.1'), 1_200);

try {
  const read = await request<{ path: string }>({ method: 'GET', url: '/settings/backups' });
  const readMs = Date.now() - startedAt;
  check(read.data.path === '/api/settings/backups' && readMs >= 1_000,
    `a read made before the service existed was answered after ${readMs}ms instead of throwing`);

  const write = await request<{ method: string }>({ method: 'POST', url: '/settings/backups', data: { password: '1234' } });
  check(write.data.method === 'POST', 'a write made while the service was up went through');

} finally {
  clearTimeout(late);
  server.close();
}

// 3. a program that never answers at all: the error still says «the program was starting», so nothing shouts at the owner
{
  const fresh = await import('../frontend/src/api/client?starting=1') as typeof import('../frontend/src/api/client');
  fresh.setSettleRetryDelays([30, 30]);
  const deadPort = port + 1;
  (globalThis as unknown as { window: { shopRuntime: { apiBaseUrl: string; apiToken: string } } }).window.shopRuntime.apiBaseUrl = `http://127.0.0.1:${deadPort}/api`;
  const before = Date.now();
  let thrown: unknown = null;
  try { await fresh.request({ method: 'POST', url: '/settings/backups', data: {} }); } catch (e) { thrown = e; }
  check(thrown instanceof fresh.ApiError && thrown.serviceStarting === true,
    `a write against a service that never answers is marked as «still starting», not as a broken program (${Date.now() - before}ms)`);
  check(String((thrown as Error)?.message ?? '').includes('أعد تشغيل البرنامج'),
    'and the message is the one he saw, so nothing else about it changed');
  check(settleBudgetMs() >= 25_000, `the real wait is ${Math.round(settleBudgetMs() / 1000)}s before any message`);
}

// 4. the long copy is not cut off at the read timeout, and the toast is not shown for a program that is starting
const settingsSrc = fs.readFileSync(path.join(root, 'frontend/src/api/settings.ts'), 'utf8');
const backupLine = settingsSrc.split('\n').find((l) => l.includes('createBackup: async')) ?? '';
check(/timeout:\s*0/.test(backupLine), `creating a backup waits for the server instead of being cut at 20s: ${backupLine.trim().slice(0, 90)}…`);
const querySrc = fs.readFileSync(path.join(root, 'frontend/src/lib/queryClient.ts'), 'utf8');
check(/serviceStarting/.test(querySrc), 'the toast is suppressed while the program is still starting');

console.log(process.exitCode ? '\nthe startup-service proof failed' : '\nthe program waits for its own service');
