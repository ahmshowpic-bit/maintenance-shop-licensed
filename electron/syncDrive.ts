/**
 * The packet folder the two devices exchange through, on this program's side: the app's hidden Google Drive folder
 * (appDataFolder), one file per name, replaced in place. It uses the same Google link as the automatic backup, so the
 * owner links Drive once and both features work.
 */
import { GoogleDrive } from './gdrive';
import type { SyncDrivePort } from '../backend/src/modules/sync/sync.service';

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
    return await this.o.drive.readText(this.refresh(), name);
  }

  async put(name: string, body: string): Promise<void> {
    // appProperties carry what the file is and when it was written, so a listing says what is in the folder
    await this.o.drive.writeText(this.refresh(), name, body, {
      app: 'fixmanager-sync', name, at: new Date().toISOString(),
    });
    this.o.log?.(`sync: wrote ${name} (${body.length} bytes)`);
  }
}
