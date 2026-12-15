// Run: npx tsx tests/sync_drive_names_smoke.ts — the one thing the exchange cannot get wrong silently: the name and the
// label the two devices agree on inside the shared hidden Drive folder.
//
// The phone (android/app/src/main/java/com/shop/maintenance/DriveBackupPlugin.java) writes and looks for
//   name = <name with '/' turned into '-'>,  appProperties.kind = 'sync'
// and it will not read a file that lacks that label. This program used to write `sync/packet-pc.json` (slash kept) with
// no `kind`, so neither side could ever see the other's file, and neither said so.
import assert from 'node:assert/strict';
import { DriveSyncFolder, driveFileName } from '../electron/syncDrive';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

/** A Drive stand-in that keeps files the way Drive does: a flat folder, name and appProperties per file. */
const files = new Map<string, { name: string; body: string; props: Record<string, string> }>();
const drive = {
  async readText(_refresh: string, name: string): Promise<string | null> {
    const f = files.get(name);
    return f ? f.body : null;
  },
  async writeText(_refresh: string, name: string, body: string, props: Record<string, string>): Promise<void> {
    files.set(name, { name, body, props });
  },
} as unknown as ConstructorParameters<typeof DriveSyncFolder>[0]['drive'];

const folder = new DriveSyncFolder({ drive, token: () => 'RT' });

// ---- what this program writes
await folder.put('sync/packet-pc.json', '{"hello":"pc"}');
const written = files.get('sync-packet-pc.json');
check('the packet is stored under a name without a slash', !!written, [...files.keys()].join(', '));
check('no file is created under the slash name', !files.has('sync/packet-pc.json'), [...files.keys()].join(', '));
check('the file carries kind = sync, which the phone requires', written?.props.kind === 'sync', JSON.stringify(written?.props));
check('and it still says which app it belongs to', written?.props.app === 'fixmanager', JSON.stringify(written?.props));

// ---- what the phone writes, read back through this program
const phoneName = 'sync-packet-android.json';
files.set(phoneName, { name: phoneName, body: '{"hello":"phone"}', props: { app: 'fixmanager', platform: 'android', kind: 'sync' } });
check('this program finds the phone packet by the same rule the phone uses', (await folder.get('sync/packet-android.json')) === '{"hello":"phone"}');

// ---- the ack, both ways
await folder.put('sync/ack-android.json', '{"throughSeq":3}');
check('the ack is stored the same way', files.has('sync-ack-android.json') && !files.has('sync/ack-android.json'), [...files.keys()].join(', '));
files.set('sync-ack-pc.json', { name: 'sync-ack-pc.json', body: '{"throughSeq":9}', props: { kind: 'sync' } });
check('and the phone ack is found', (await folder.get('sync/ack-pc.json')) === '{"throughSeq":9}');

// ---- the rule itself, stated once
check('the rule is exactly the phone’s: every slash becomes a dash', driveFileName('sync/packet-pc.json') === 'sync-packet-pc.json' && driveFileName('sync/ack-android.json') === 'sync-ack-android.json');
check('a name with no slash is left alone', driveFileName('plain.json') === 'plain.json');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
