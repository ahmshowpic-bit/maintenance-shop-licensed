import crypto from 'node:crypto';
import type { SettingsRepository } from '../../core/database/coreRepositories';
import { AppError } from '../../core/errors';

/** Keys start with "pin_": SettingsRepository.allPublic() never returns them and the shop-info API refuses to write them. */
const PIN_KEY = 'pin_hash';
const RECOVERY_KEY = 'pin_recovery_hash';
const MAX_FAILS = 5;
/** Repeated lockouts escalate (30 s, then 2 min, then 10 min at most); the level is persisted, a success resets it. */
export const LOCKOUT_STEPS_MS = [30_000, 120_000, 600_000] as const;

/**
 * Wrong-PIN throttling persisted in settings (pin_* keys: never sent to the UI, never synced, kept across restarts
 * and across backup restores), so closing and reopening the app does not reset the wait. One instance per person:
 * the manager uses prefix "pin_", a technician "pin_tech_<id>_".
 */
export class PersistentLockout {
  constructor(private readonly settings: SettingsRepository, private readonly prefix: string) {}

  private num(suffix: string): number {
    const n = Number(this.settings.get(this.prefix + suffix));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  private put(suffix: string, value: number): void { this.settings.set(this.prefix + suffix, String(value)); }

  guard(): void {
    const wait = this.num('blocked_until') - Date.now();
    if (wait > 0) {
      const when = wait >= 60_000 ? `${Math.ceil(wait / 60_000)} دقيقة` : `${Math.ceil(wait / 1000)} ثانية`;
      throw new AppError('UNAUTHORIZED', `محاولات كثيرة خاطئة. انتظر ${when} ثم حاول مرة أخرى`, 429);
    }
  }
  miss(message: string): never {
    const fails = this.num('fails') + 1;
    if (fails >= MAX_FAILS) {
      const level = this.num('lockouts');
      this.put('fails', 0);
      this.put('lockouts', level + 1);
      this.put('blocked_until', Date.now() + LOCKOUT_STEPS_MS[Math.min(level, LOCKOUT_STEPS_MS.length - 1)]!);
    } else this.put('fails', fails);
    throw new AppError('UNAUTHORIZED', message, 401);
  }
  pass(): void { this.put('fails', 0); this.put('blocked_until', 0); this.put('lockouts', 0); }
  clear(): void { this.pass(); }
}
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
 * persistently (5 misses -> an escalating pause, kept in settings) so neither a script in the UI nor restarting the
 * app can brute-force the keypad.
 */
export class PinService {
  private readonly lockout: PersistentLockout;
  constructor(private readonly settings: SettingsRepository) { this.lockout = new PersistentLockout(settings, 'pin_'); }

  get enabled(): boolean { return !!this.settings.get(PIN_KEY); }

  private guard(): void { this.lockout.guard(); }
  private miss(message: string): never { return this.lockout.miss(message); }
  private pass(): void { this.lockout.pass(); }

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

  private clear(): void { this.settings.set(PIN_KEY, ''); this.settings.set(RECOVERY_KEY, ''); this.lockout.clear(); }
}
