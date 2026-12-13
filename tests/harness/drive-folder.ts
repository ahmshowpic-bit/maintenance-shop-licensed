/**
 * A stand-in for the app's hidden Google Drive folder (appDataFolder), behaving like the real one:
 *  - files are looked up by name inside one flat folder;
 *  - writing the same name REPLACES the content (Drive's files.update with uploadType=media), it does not add a second file;
 *  - every file carries appProperties, and a listing returns them;
 *  - reading a name that was never written returns null, not an error.
 *
 * It can also misbehave the way a real connection does, so the exchange is tested against that and not only against a happy
 * path: an upload that is dropped before the other side ever reads it, an ack that is lost, a file the other side never
 * looks at, and a body that is truncated on the way up.
 */
export interface StoredFile { name: string; body: string; props: Record<string, string>; at: string }

export class DriveFolder {
  private readonly files = new Map<string, StoredFile>();
  /** fault injection */
  dropPut = 0;          // the next N puts report success but leave nothing behind (a lost upload)
  dropPutMatching: string | null = null;   // drop only a put whose name contains this (e.g. the packet, not the ack)
  truncatePut = 0;      // the next N puts store a broken (half) body
  puts = 0;
  gets = 0;

  put(name: string, body: string, props: Record<string, string> = {}): void {
    this.puts++;
    if (this.dropPutMatching && name.includes(this.dropPutMatching)) { this.dropPutMatching = null; return; }
    if (this.dropPut > 0) { this.dropPut--; return; }
    if (this.truncatePut > 0) { this.truncatePut--; this.files.set(name, { name, body: body.slice(0, Math.floor(body.length / 2)), props, at: new Date().toISOString() }); return; }
    this.files.set(name, { name, body, props, at: new Date().toISOString() });
  }

  get(name: string): string | null {
    this.gets++;
    return this.files.get(name)?.body ?? null;
  }

  /** What the app shows as the folder contents: name, size and the appProperties it wrote. */
  list(): Array<{ name: string; bytes: number; props: Record<string, string> }> {
    return [...this.files.values()].map((f) => ({ name: f.name, bytes: f.body.length, props: f.props }));
  }

  /** The other device is off: it simply never reads. */
  has(name: string): boolean { return this.files.has(name); }
  remove(name: string): void { this.files.delete(name); }
  get size(): number { return this.files.size; }

  /** The store the sync engine talks to, in the shape the phone fills with Google Drive. */
  store(): { put(name: string, body: string): Promise<void>; get(name: string): Promise<string | null> } {
    return {
      put: async (name, body) => { this.put(name, body, { app: 'fixmanager', platform: name.includes('pc') ? 'pc' : 'android', kind: 'sync' }); },
      get: async (name) => this.get(name),
    };
  }
}
