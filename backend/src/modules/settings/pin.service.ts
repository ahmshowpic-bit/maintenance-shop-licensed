import crypto from 'node:crypto';
import type { SettingsRepository } from '../../core/database/coreRepositories';
import { AppError } from '../../core/errors';

/** Keys start with "pin_": SettingsRepository.allPublic() never returns them and the shop-info API refuses to write them. */
const PIN_KEY = 'pin_hash';
const RECOVERY_KEY = 'pin_recovery_hash';
const MAX_FAILS = 5;
const LOCKOUT_MS = 30_000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';        // no 0/O/1/I: easy to copy by hand

const scrypt = (secret: string, salt: Buffer): Buffer => crypto.scryptSync(secret, salt, 32);
export function seal(secret: string): string {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${scrypt(secret, salt).toString('hex')}`;
}
export function matches(secret: string, stored: string | undefined): boolean {
  if (!stored) return false;
  const [s, h] = stored.split(':');
  if (!s || !h) return false;
  const expected = Buffer.from(h, 'hex');
  const actual = scrypt(secret, Buffer.from(s, 'hex'));
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
export const normalizeRecoveryKey = (k: string): string => k.toUpperCase().replace(/[^A-Z0-9]/g, '');
function newRecoveryKey(): string {
  const bytes = crypto.randomBytes(16);
  const chars = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]!).join('');
  return chars.match(/.{4}/g)!.join('-');
}

/**
 * Optional 4-digit app lock. Only salted scrypt hashes are stored (PIN and recovery key). Wrong attempts are throttled
 * in memory (5 misses -> 30 s pause) so the keypad cannot be brute-forced by a script in the UI.
 */
export class PinService {
  private fails = 0;
  private blockedUntil = 0;
  constructor(private readonly settings: SettingsRepository) {}

  get enabled(): boolean { return !!this.settings.get(PIN_KEY); }

  private guard(): void {
    const wait = this.blockedUntil - Date.now();
    if (wait > 0) throw new AppError('UNAUTHORIZED', `محاولات كثيرة خاطئة. انتظر ${Math.ceil(wait / 1000)} ثانية ثم حاول مرة أخرى`, 429);
  }
  private miss(message: string): never {
    this.fails += 1;
    if (this.fails >= MAX_FAILS) { this.fails = 0; this.blockedUntil = Date.now() + LOCKOUT_MS; }
    throw new AppError('UNAUTHORIZED', message, 401);
  }
  private pass(): void { this.fails = 0; this.blockedUntil = 0; }

  private requirePin(pin: string | undefined): void {
    this.guard();
    if (!pin || !matches(pin, this.settings.get(PIN_KEY))) this.miss('الرمز غير صحيح');
    this.pass();
  }

  verify(pin: string): { ok: true } { this.requirePin(pin); return { ok: true }; }

  /** First activation needs no current PIN; changing it does. Returns a NEW recovery key (shown once, only its hash is kept). */
  set(pin: string, currentPin?: string): { recoveryKey: string } {
    if (this.enabled) this.requirePin(currentPin);
    const recoveryKey = newRecoveryKey();
    this.settings.set(PIN_KEY, seal(pin));
    this.settings.set(RECOVERY_KEY, seal(normalizeRecoveryKey(recoveryKey)));
    return { recoveryKey };
  }

  disable(pin: string): { disabled: true } {
    this.requirePin(pin);
    this.clear();
    return { disabled: true };
  }

  /** Forgot the PIN: the saved recovery key removes the lock (the owner then sets a new PIN if wanted). */
  recover(key: string): { disabled: true } {
    this.guard();
    if (!matches(normalizeRecoveryKey(key), this.settings.get(RECOVERY_KEY))) this.miss('مفتاح الاسترجاع غير صحيح');
    this.pass();
    this.clear();
    return { disabled: true };
  }

  private clear(): void { this.settings.set(PIN_KEY, ''); this.settings.set(RECOVERY_KEY, ''); }
}
