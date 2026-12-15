/**
 * The packet folder the two devices exchange through, on this program's side: the app's hidden Google Drive folder
 * (appDataFolder), one file per name, replaced in place. It uses the same Google link as the automatic backup, so the
 * owner links Drive once and both features work.
 */
import { GoogleDrive } from './gdrive';
import type { SyncDrivePort } from '../backend/src/modules/sync/sync.service';

/**
 * The name the file carries on Drive. The phone cannot use a slash (it turns the same names into dashes before it talks
 * to Drive), so the folder holds `sync-packet-pc.json`, never `sync/packet-pc.json`. Both devices have to agree on this
 * or neither can see the other's file, and neither says so: a file that is not found is simply "nothing new".
 */
export const driveFileName = (name: string): string => name.replace(/\//g, '-');

export class DriveSyncFolder implements SyncDrivePort {
  constructor(private readonly o: {
    drive: GoogleDrive;
    /** The refresh token of the linked Google account, or null when it is not linked. */
    token: () => string | null;
    log?: (message: string) => void;
  }) {}

  private refresh(): string {
    const t = this.o.token();
    if (!t) throw new Error('حساب Google مش مربوط على الجهاز ده');
    return t;
  }

  async get(name: string): Promise<string | null> {
    return await this.o.drive.readText(this.refresh(), driveFileName(name));
  }

  async put(name: string, body: string): Promise<void> {
    // appProperties carry what the file is and when it was written, so a listing says what is in the folder.
    // `kind` is what the phone looks for before it will read a file: without it the phone treats our packet as a
    // stranger's file and reports "nothing new".
    const file = driveFileName(name);
    await this.o.drive.writeText(this.refresh(), file, body, {
      app: 'fixmanager', kind: 'sync', name: file, at: new Date().toISOString(),
    });
    this.o.log?.(`sync: wrote ${file} (${body.length} bytes)`);
  }
}
