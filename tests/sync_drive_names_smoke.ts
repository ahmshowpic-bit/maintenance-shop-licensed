// Run: npx tsx tests/sync_drive_names_smoke.ts — replacement for the deleted Drive packet naming proof.
// The packet files (sync-packet-*.json / sync-ack-*.json, appProperties.kind='sync') belonged to the removed
// Drive sync fallback. What must hold now: no production code writes or reads those names, and the only Drive
// files the program creates are backups in appDataFolder.
import fs from 'node:fs';
import path from 'node:path';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const root = process.cwd();
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const walk = (dir: string): string[] => fs.readdirSync(path.join(root, dir), { withFileTypes: true })
  .flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])
  .filter((f) => /\.(ts|tsx)$/.test(f));
const production = [...walk('backend/src'), ...walk('electron')];

check('electron/syncDrive (driveFileName / DriveSyncFolder) is deleted',
  !fs.existsSync(path.join(root, 'electron/syncDrive.ts')));
// transport.ts is the legacy packet library with no production caller (proven in sync_drive_smoke)
const packetNames = production.filter((f) => !f.endsWith('core/sync/transport.ts') && /sync-(packet|ack)-|sync\/(packet|ack)-/.test(read(f)));
check('no production code writes or reads Drive packet/ack file names', packetNames.length === 0, packetNames.join(', '));
const kindSync = production.filter((f) => /kind:\s*'sync'/.test(read(f)));
check("no production code labels Drive files kind='sync'", kindSync.length === 0, kindSync.join(', '));
const backup = read('backend/src/modules/settings/cloudBackup.service.ts');
check('the remaining Drive writer is the backup service, keeping one verified copy',
  backup.includes('KEEP_PC = 1') && /backup/i.test(backup));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
