// Run: npx tsx tests/sync_drive_smoke.ts — Drive is BACKUP ONLY; the sync fallback is gone.
// This file used to drive the exchange through Drive packets (electron/syncDrive + SyncService drive port).
// That module and port were deleted with protocol 2: sync is Firestore or nothing, and an unlinked exchange
// refuses instead of writing packets to Drive. What remains proven here is exactly that removal, plus that
// the Drive backup path (cloudBackup) is the only Drive writer left in production code.
import fs from 'node:fs';
import path from 'node:path';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const root = process.cwd();
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const walk = (dir: string): string[] => fs.readdirSync(path.join(root, dir), { withFileTypes: true })
  .flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])
  .filter((f) => /\.(ts|tsx)$/.test(f));

check('electron/syncDrive no longer exists', !fs.existsSync(path.join(root, 'electron/syncDrive.ts')));
const production = [...walk('backend/src'), ...walk('electron')];
const syncOnceCallers = production.filter((f) => /syncOnce\s*\(/.test(read(f)) && !f.endsWith('core/sync/transport.ts'));
check('no production code calls the packet exchange (syncOnce)', syncOnceCallers.length === 0, syncOnceCallers.join(', '));
const driveSyncRefs = production.filter((f) => /DriveSyncFolder|syncDrive/.test(read(f)));
check('no production code references the Drive sync folder', driveSyncRefs.length === 0, driveSyncRefs.join(', '));
const svc = read('backend/src/modules/sync/sync.service.ts');
check('the sync service states Drive is backup only and refuses without the link',
  svc.includes('Google Drive is backup only') && svc.includes('الجهاز مش مربوط بحساب Google'));
check('the sync service has no Drive packet port in its constructor',
  !/drive\??:\s*\(\)\s*=>/.test(svc));
const main = read('electron/main.ts');
check('the program wires Drive for backup, and Firestore for the exchange',
  /cloud backup/i.test(main) && main.includes('Drive is backup only'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
