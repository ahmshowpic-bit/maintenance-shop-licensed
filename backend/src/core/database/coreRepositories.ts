import { AppError } from '../errors';
import { nowIso } from '../utils/dates';
import { BaseRepository } from './baseRepository';

/**
 * The shop's own details are the one part of `settings` that travels: they live in the `shop_profile` row (one row, synced),
 * not in a local-only key. These three names are read and written there so every caller stays exactly as it was.
 */
const PROFILE_COLUMNS: Record<string, 'name' | 'phone' | 'address'> = {
  shop_name: 'name', shop_phone: 'phone', shop_address: 'address',
};

export class SettingsRepository extends BaseRepository {
  get(key: string): string | undefined {
    const col = PROFILE_COLUMNS[key];
    if (col) {
      const row = this.stmt(`SELECT ${col} AS v FROM shop_profile WHERE id = 1`).get() as { v: string } | undefined;
      return row?.v ?? '';
    }
    return (this.stmt('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
  }
  set(key: string, value: string): void {
    const col = PROFILE_COLUMNS[key];
    if (col) {
      // the row's updated_at is what settles it with the other device: the last save wins, on either side
      this.stmt('UPDATE shop_profile SET ' + col + ' = ?, updated_at = ? WHERE id = 1').run(value, nowIso());
      return;
    }
    this.stmt(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .run(key, value, nowIso());
  }
  setMany(values: Record<string, string>): void {
    this.requireTx('settings.setMany');
    for (const [k, v] of Object.entries(values)) this.set(k, v);
  }
  /** Everything except secrets (pin_*), safe to send to the UI. The shop's details come from their synced row. */
  allPublic(): Record<string, string> {
    const rows = this.stmt(`SELECT key, value FROM settings WHERE key NOT LIKE 'pin\\_%' ESCAPE '\\'`).all() as Array<{ key: string; value: string }>;
    const out = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    const profile = this.stmt('SELECT name, phone, address FROM shop_profile WHERE id = 1').get() as { name: string; phone: string; address: string } | undefined;
    if (profile) for (const [key, col] of Object.entries(PROFILE_COLUMNS)) out[key] = profile[col];
    return out;
  }
}

export class SequenceRepository extends BaseRepository {
  /** Atomically takes the next number. Numbers are never reused, even if the owning row is deleted.
   *  Self-healing: synced rows can leave the counter behind numbers already in repairs
   *  (sequences are outside sync scope), so taken values are skipped instead of colliding. */
  next(name: 'repair_number' | 'device_code'): number {
    this.requireTx(`sequence.${name}`);
    for (let attempt = 0; attempt < 100000; attempt++) {
      const row = this.stmt('UPDATE sequences SET value = value + 1 WHERE name = ? RETURNING value').get(name) as { value: number } | undefined;
      if (!row) throw new AppError('INTERNAL_ERROR', `Unknown sequence ${name}`, 500);
      const taken = name === 'repair_number'
        ? this.stmt('SELECT 1 AS x FROM repairs WHERE repair_number = ?').get(row.value)
        : this.stmt('SELECT 1 AS x FROM repairs WHERE device_code = ?').get(`DV-${String(row.value).padStart(4, '0')}`);
      if (!taken) return row.value;
    }
    throw new AppError('INTERNAL_ERROR', `No free ${name}`, 500);
  }
}
