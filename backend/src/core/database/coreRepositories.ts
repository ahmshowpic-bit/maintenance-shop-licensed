import { AppError } from '../errors';
import { nowIso } from '../utils/dates';
import { BaseRepository } from './baseRepository';

export class SettingsRepository extends BaseRepository {
  get(key: string): string | undefined {
    return (this.stmt('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
  }
  set(key: string, value: string): void {
    this.stmt(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .run(key, value, nowIso());
  }
  setMany(values: Record<string, string>): void {
    this.requireTx('settings.setMany');
    for (const [k, v] of Object.entries(values)) this.set(k, v);
  }
  /** Everything except secrets (pin_*), safe to send to the UI. */
  allPublic(): Record<string, string> {
    const rows = this.stmt(`SELECT key, value FROM settings WHERE key NOT LIKE 'pin\\_%' ESCAPE '\\'`).all() as Array<{ key: string; value: string }>;
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }
}

export class SequenceRepository extends BaseRepository {
  /** Atomically takes the next number. Numbers are never reused, even if the owning row is deleted. */
  next(name: 'repair_number' | 'device_code'): number {
    this.requireTx(`sequence.${name}`);
    const row = this.stmt('UPDATE sequences SET value = value + 1 WHERE name = ? RETURNING value').get(name) as { value: number } | undefined;
    if (!row) throw new AppError('INTERNAL_ERROR', `Unknown sequence ${name}`, 500);
    return row.value;
  }
}
