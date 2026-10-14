import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../errors';

/**
 * Key management for the encrypted database.
 *
 * Mode A (implemented): random 256-bit key, sealed with Electron safeStorage (Windows DPAPI,
 *   bound to the current Windows user) and stored inside config.json under "keyring".
 * Mode B (future): key derived from a user password (scrypt/argon2). Only the interface exists;
 *   adding it = writing a KeyProvider and registering it. No other file changes.
 */
export type KeyMode = 'A' | 'B';

/** Subset of Electron's safeStorage (injected so the backend never imports 'electron'). */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface KeyringRecord {
  version: 1;
  mode: KeyMode;
  createdAt: string;
  /** Mode A: base64( safeStorage.encrypt( hex(key) ) ) */
  encryptedKey?: string;
  /** Mode B (future): KDF parameters + salt, never the key. */
  kdf?: { name: 'scrypt' | 'argon2id'; salt: string; params: Record<string, number> };
}

export interface KeyUnlockContext { password?: string }

export interface KeyProvider {
  readonly mode: KeyMode;
  /** Create a brand-new key and the record that lets us recover it later. */
  provision(ctx?: KeyUnlockContext): { key: Buffer; record: KeyringRecord };
  /** Recover the key from an existing record. */
  unlock(record: KeyringRecord, ctx?: KeyUnlockContext): Buffer;
  /** Seal an EXISTING key (restoring a backup made on another PC): same record shape as provision(), but the key is given. */
  seal?(key: Buffer, ctx?: KeyUnlockContext): KeyringRecord;
}

export interface KeyringStore {
  load(): KeyringRecord | null;
  save(record: KeyringRecord): void;
}

const KEY_BYTES = 32;

export class SafeStorageKeyProvider implements KeyProvider {
  readonly mode = 'A' as const;
  constructor(private readonly safeStorage: SafeStorageLike) {}

  private ensureAvailable(): void {
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new AppError('KEY_UNAVAILABLE', 'Windows DPAPI / safeStorage is not available', 500);
    }
  }

  provision(): { key: Buffer; record: KeyringRecord } {
    const key = randomBytes(KEY_BYTES);
    return { key, record: this.seal(key) };
  }

  seal(key: Buffer): KeyringRecord {
    this.ensureAvailable();
    if (key.length !== KEY_BYTES) throw new AppError('KEY_UNAVAILABLE', 'Key must be 32 bytes', 500);
    const sealed = this.safeStorage.encryptString(key.toString('hex'));
    return { version: 1, mode: 'A', createdAt: new Date().toISOString(), encryptedKey: sealed.toString('base64') };
  }

  unlock(record: KeyringRecord): Buffer {
    this.ensureAvailable();
    if (!record.encryptedKey) throw new AppError('KEY_MISSING', 'Keyring record has no encrypted key', 500);
    let hex: string;
    try {
      hex = this.safeStorage.decryptString(Buffer.from(record.encryptedKey, 'base64'));
    } catch {
      // Typical cause: data folder copied to another Windows user/PC. Use a .msbak backup instead.
      throw new AppError('KEY_UNAVAILABLE', 'Cannot decrypt the database key for this Windows user', 500);
    }
    const key = Buffer.from(hex, 'hex');
    if (key.length !== KEY_BYTES) throw new AppError('KEY_UNAVAILABLE', 'Stored key is corrupt', 500);
    return key;
  }
}

/** config.json store. Preserves unrelated config keys, writes atomically, keeps a .bak of the previous file. */
export class FileKeyringStore implements KeyringStore {
  constructor(private readonly configPath: string) {}

  private readConfig(): Record<string, unknown> {
    for (const p of [this.configPath, `${this.configPath}.bak`]) {
      try { return JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>; } catch { /* try next */ }
    }
    return {};
  }

  load(): KeyringRecord | null {
    const rec = this.readConfig().keyring as KeyringRecord | undefined;
    return rec && rec.version === 1 ? rec : null;
  }

  save(record: KeyringRecord): void {
    const cfg = { ...this.readConfig(), keyring: record };
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    const tmp = `${this.configPath}.tmp`;
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeSync(fd, JSON.stringify(cfg, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (fs.existsSync(this.configPath)) fs.copyFileSync(this.configPath, `${this.configPath}.bak`);
    fs.renameSync(tmp, this.configPath);
  }
}

export class KeyManager {
  private readonly providers = new Map<KeyMode, KeyProvider>();

  constructor(
    private readonly store: KeyringStore,
    providers: KeyProvider[],
    private readonly preferredMode: KeyMode = 'A',
  ) {
    providers.forEach((p) => this.providers.set(p.mode, p));
  }

  private provider(mode: KeyMode): KeyProvider {
    const p = this.providers.get(mode);
    if (!p) throw new AppError('KEY_UNAVAILABLE', `Key mode ${mode} is not supported in this build`, 500);
    return p;
  }

  hasKey(): boolean { return this.store.load() !== null; }

  /** A keyring record that protects `key` for THIS machine/user (used when a backup from another PC is restored). */
  sealExisting(key: Buffer, ctx?: KeyUnlockContext): KeyringRecord {
    const p = this.provider(this.preferredMode);
    if (!p.seal) throw new AppError('KEY_UNAVAILABLE', `Key mode ${this.preferredMode} cannot adopt an existing key`, 500);
    return p.seal(key, ctx);
  }

  /**
   * Safe bootstrap rule: a NEW key is only ever created when there is no database file yet.
   * If a database exists but the keyring is gone we refuse (KEY_MISSING) instead of silently
   * generating a key that can never open the existing file.
   */
  resolveForDatabase(dbFileExists: boolean, ctx?: KeyUnlockContext): { key: Buffer; created: boolean } {
    const record = this.store.load();
    if (record) return { key: this.provider(record.mode).unlock(record, ctx), created: false };
    if (dbFileExists) {
      throw new AppError('KEY_MISSING', 'Database exists but its key record is missing. Restore a backup.', 500);
    }
    const { key, record: fresh } = this.provider(this.preferredMode).provision(ctx);
    this.store.save(fresh);                                   // persist BEFORE the db file is created
    const check = this.provider(fresh.mode).unlock(this.store.load()!, ctx);
    if (!check.equals(key)) throw new AppError('KEY_UNAVAILABLE', 'Key round-trip verification failed', 500);
    return { key, created: true };
  }
}
