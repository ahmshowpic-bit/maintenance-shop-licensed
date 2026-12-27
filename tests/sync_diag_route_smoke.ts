import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createErrorHandler } from '../backend/src/core/errors/errorHandler';
import { clearSyncDiagBuffer, setSyncDiagEnabled, syncDiagTail } from '../backend/src/core/sync/diagnostics';
import { createSyncRouter } from '../backend/src/modules/sync/sync.routes';
import type { SyncService } from '../backend/src/modules/sync/sync.service';

const app = express();
app.use(express.json());
const failure = new Error('firestore PATCH 403: PERMISSION_DENIED');
const service = { compareResendCreate: async () => { throw failure; } } as unknown as SyncService;
app.use('/api/sync', createSyncRouter(service));
const logged: Array<{ extra: unknown; label?: string }> = [];
app.use(createErrorHandler({ error: (extra, label) => logged.push({ extra, label }) }));
const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
try {
  const address = server.address() as AddressInfo;
  setSyncDiagEnabled(true);
  clearSyncDiagBuffer();
  const response = await fetch(`http://127.0.0.1:${address.port}/api/sync/compare-resend/session`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(response.status, 500);
  const body = await response.json() as { error?: { code?: string; message?: string } };
  assert.equal(body.error?.code, 'INTERNAL_ERROR');
  assert.equal(body.error?.message, 'حدث خطأ غير متوقع. حاول مرة أخرى، وإذا تكرر الخطأ أعد تشغيل البرنامج.');
  assert.equal(logged.length, 1);
  assert.equal(logged[0]?.label, 'request failed');
  const line = syncDiagTail(10).find((entry) => entry.gate === 'compare-session-create');
  assert.ok(line, 'session create failure reaches the sync diagnostics buffer');
  assert.equal(line.outcome, 'failed');
  assert.match(line.error ?? '', /PERMISSION_DENIED/);
  console.log('PASS session-create failures are recorded in sync diagnostics and still rethrow as a generic 500');
} finally {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
