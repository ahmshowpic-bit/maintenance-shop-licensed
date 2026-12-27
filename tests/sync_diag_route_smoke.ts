import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { serializeLogExtra } from '../electron/logSerializer';
import { createErrorHandler } from '../backend/src/core/errors/errorHandler';
import { clearSyncDiagBuffer, setSyncDiagEnabled, syncDiagTail } from '../backend/src/core/sync/diagnostics';
import { createSyncRouter } from '../backend/src/modules/sync/sync.routes';
import type { SyncService } from '../backend/src/modules/sync/sync.service';

const app = express();
app.use(express.json());
const thrown = new Error('هوية الهاتف غير مطابقة لجلسة المقارنة.');
const service = {
  compareResendCreate: async () => { throw new Error('تعذّر إنشاء جلسة المقارنة.'); },
  compareResendRead: async () => ({ sessionId: '', generation: 0, device: 'pc', own: {}, peer: null, peerReady: false, excludedWithoutUid: 0 }),
  compareResendPublish: async () => { throw thrown; },
  compareResendRows: async () => { throw new Error('تعذّر تسجيل الصف للإرسال.'); },
  compare: async () => { throw new Error('outside compare-resend'); },
} as unknown as SyncService;
const routeLogs: Array<{ extra: unknown; message?: string }> = [];
const globalLogs: unknown[] = [];
app.use('/api/sync', createSyncRouter(service, { error: (extra, message) => routeLogs.push({ extra, message }) }));
app.use(createErrorHandler({ error: (extra) => globalLogs.push(extra) }));
const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
try {
  const address = server.address() as AddressInfo;
  setSyncDiagEnabled(true);
  clearSyncDiagBuffer();

  const published = await fetch(`http://127.0.0.1:${address.port}/api/sync/compare-resend/${'a'.repeat(32)}/publish`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(published.status, 400);
  const publishedBody = await published.json() as { error?: { code?: string; message?: string } };
  assert.equal(publishedBody.error?.message, thrown.message);
  assert.equal(publishedBody.error?.code, 'COMPARE_ROUTE_ERROR');
  const publishDiag = syncDiagTail(10).find((line) => line.gate === 'compare-resend-publish');
  assert.ok(publishDiag);
  assert.equal(publishDiag.outcome, 'failed');
  assert.equal(publishDiag.error, thrown.message);
  const publishLog = routeLogs.find((entry) => (entry.extra as { route?: string }).route === 'compare-resend-publish');
  assert.ok(publishLog);
  assert.equal((publishLog.extra as { message?: string }).message, thrown.message);
  assert.equal(publishLog.message, 'sync compare route failed');
  const appLogExtra = serializeLogExtra(publishLog.extra) as { route?: string; message?: string };
  assert.equal(appLogExtra.route, 'compare-resend-publish');
  assert.equal(appLogExtra.message, thrown.message);
  assert.equal(globalLogs.length, 0, 'compare route errors do not fall through to generic 500 logging');

  const create = await fetch(`http://127.0.0.1:${address.port}/api/sync/compare-resend/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(create.status, 400);
  assert.equal((await create.json() as { error?: { message?: string } }).error?.message, 'تعذّر إنشاء جلسة المقارنة.');
  assert.ok(syncDiagTail(10).some((line) => line.gate === 'compare-resend-session-create'));

  const missing = await fetch(`http://127.0.0.1:${address.port}/api/sync/compare-resend`);
  assert.equal(missing.status, 400);
  assert.equal((await missing.json() as { error?: { message?: string } }).error?.message, 'أدخل معرّف جلسة المقارنة.');
  assert.ok(syncDiagTail(10).some((line) => line.gate === 'compare-resend-read'));

  const invalidRows = await fetch(`http://127.0.0.1:${address.port}/api/sync/compare-resend/resend`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rows: [{ tbl: 'capital_transactions', rowUid: '' }] }) });
  assert.equal(invalidRows.status, 400);
  assert.ok((await invalidRows.json() as { error?: { message?: string } }).error?.message);
  assert.ok(syncDiagTail(10).some((line) => line.gate === 'compare-resend-resend'));
  const resend = await fetch(`http://127.0.0.1:${address.port}/api/sync/compare-resend/resend`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rows: [{ tbl: 'capital_transactions', rowUid: 'uid-1' }] }) });
  assert.equal(resend.status, 400);
  assert.equal((await resend.json() as { error?: { message?: string } }).error?.message, 'تعذّر تسجيل الصف للإرسال.');

  const unrelated = await fetch(`http://127.0.0.1:${address.port}/api/sync/compare`);
  assert.equal(unrelated.status, 500, 'the change is scoped to compare-resend routes');
  assert.equal(globalLogs.length, 1);
  console.log('PASS compare-resend errors return their message as 400, record route diagnostics and app-log entries; other sync routes retain generic handling');
} finally {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
