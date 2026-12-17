// Run: npx tsx tests/cloudRelink_smoke.ts (from the repo root)
//
// The Windows failure he hit on 2026-12-17: the card said «الحالة: متصل» with yesterday's backup date while every run failed,
// because Google answered 401 unauthorized_client for a refresh token issued by the OLD (deleted) OAuth client. Only
// `invalid_grant` used to mark the account as needing a re-link, so the app kept retrying and looked healthy.
//
// Proven here: the codes that can never be fixed by retrying (invalid_grant, invalid_client, unauthorized_client, token_401)
// all put the card in needs_reauth; a code that is merely «try again later» does not. No HTTP and no consent screen: the
// drive is a stub, so this runs anywhere.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { CloudBackupService, RELINK_CODES } from '../backend/src/modules/settings/cloudBackup.service';
import { cloudError, type CloudDrive } from '../backend/src/modules/settings/cloudDrive';

let n = 0; const t = (s: string) => { n++; console.log(`  ✓ ${s}`); };
const here = path.dirname(new URL(import.meta.url).pathname);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-relink-'));
const dbPath = path.join(dir, 'shop.db');
const key = Buffer.alloc(32, 7);
const app = openDatabase({ path: dbPath, key });
migrate({ db: app.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app.capabilities });
app.db.prepare(`INSERT INTO categories (name, is_screen, is_system) VALUES ('seed', 0, 0)`).run();

const stateFile = path.join(dir, 'cloud-backup.json');
const seal = { available: () => true, enc: (p: string) => 'E:' + p, dec: (s: string) => s.slice(2) };

/** A linked PC: the state file holds a refresh token and the four-digit Drive code, exactly like a real install. */
const linked = (): void => fs.writeFileSync(stateFile, JSON.stringify({ refreshTokenEnc: 'E:REFRESH-OLD', passwordEnc: 'E:1234', connectedAt: new Date().toISOString() }));
const driveThatFails = (code: string): CloudDrive => ({
  authorize: async () => 'REFRESH-NEW',
  upload: async () => { throw cloudError(code); },
  list: async () => [],
  remove: async () => undefined,
  revoke: async () => undefined,
});
const mk = (code: string) => {
  linked();
  return new CloudBackupService(app.db, { dbPath, key, stateFile, seal, drive: driveThatFails(code), now: () => new Date(2026, 11, 17, 10, 0, 0), log: () => undefined });
};

// ---- what the card must do
for (const code of ['invalid_grant', 'invalid_client', 'unauthorized_client', 'token_401']) {
  const svc = mk(code);
  assert.equal(svc.status().state, 'connected');                       // it starts out looking fine, which is the trap
  await svc.runNow(true).catch(() => undefined);
  assert.equal(svc.status().state, 'needs_reauth', `${code} must ask for a re-link`);
  assert.equal(svc.status().lastError?.code, code);
  t(`${code} -> needs_reauth (the card says «لازم تعيد الربط» instead of «متصل» with a stale date)`);
}

// ---- and what it must NOT do: an ordinary failure is retried, not turned into a re-link
const transient = mk('api_disabled');
await transient.runNow(true).catch(() => undefined);
assert.equal(transient.status().state, 'connected');
assert.equal(transient.status().lastError?.code, 'api_disabled');
t('api_disabled -> still connected, retried on the backoff (a disabled API is not a dead link)');

// ---- the list itself, so a future code cannot be silently left out
assert.deepEqual([...RELINK_CODES].sort(), ['invalid_client', 'invalid_grant', 'token_401', 'unauthorized_client']);
t('RELINK_CODES holds exactly the four codes that a retry can never fix');

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${n} passed, 0 failed`);
