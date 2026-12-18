import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, formatTime } from '../src/lib/dates';

describe('English numerals for dates and times', () => {
  it('formats clearly with Western digits', () => {
    expect(formatDate('2026-12-18T20:16:15.000Z')).toBe('18/12/2026');
    expect(formatDateTime('2026-12-18T20:16:15.000Z')).toMatch(/^18\/12\/2026, 10:16 pm$/i);
    expect(formatTime('2026-12-18T23:07:00.000Z')).toMatch(/^1:07 AM$/i);
    for (const s of [formatDate('2026-12-18T20:16:15.000Z'), formatDateTime('2026-12-18T20:16:15.000Z')]) {
      expect(s).not.toMatch(/[٠-٩]/);
    }
  });
  it('no Arabic-Indic locale formatting remains in the UI source', () => {
    const root = new URL('../src/', import.meta.url).pathname;
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
    });
    for (const file of walk(root)) expect(readFileSync(file, 'utf8'), file).not.toContain('ar-EG');
  });
});
