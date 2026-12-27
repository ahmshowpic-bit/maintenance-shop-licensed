import assert from 'node:assert/strict';
import { serializeLogExtra } from '../electron/logSerializer';

const error = Object.assign(new Error('firestore PATCH 403: PERMISSION_DENIED; Bearer abc.def.ghi'), {
  status: 403,
  body: 'PERMISSION_DENIED access_token=do-not-log user@example.com',
});
const payload = serializeLogExtra({ err: error, method: 'POST', url: '/api/sync/compare-resend/session' });
const text = JSON.stringify(payload);
const parsed = JSON.parse(text) as { err: { name: string; message: string; status: number; body: string }; method: string; url: string };
assert.equal(parsed.err.status, 403);
assert.match(parsed.err.message, /PERMISSION_DENIED/);
assert.match(parsed.err.body, /PERMISSION_DENIED/);
assert.equal(parsed.method, 'POST');
assert.equal(parsed.url, '/api/sync/compare-resend/session');
assert.ok(!text.includes('abc.def.ghi'));
assert.ok(!text.includes('do-not-log'));
assert.ok(!text.includes('user@example.com'));

const circular: Record<string, unknown> = {};
circular.self = circular;
assert.doesNotThrow(() => JSON.stringify(serializeLogExtra(circular)));
console.log('PASS nested errors preserve status/message safely; circular log extras do not suppress app.log');
