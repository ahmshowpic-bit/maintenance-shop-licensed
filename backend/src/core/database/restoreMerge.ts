import type { Db } from './connection';

/**
 * What a restore must NOT take from the backup: this device's lock. Runs on the STAGED copy (never on live data) while the live database is
 * still open, so every restore path (phone, Drive, local Windows backup) behaves the same.
 *
 *  - settings keys below: the local value is written into the staged copy; a key the device does not have is removed from it.
 *  - technicians: matched by normalized name. Same person in both -> the LOCAL row (name, code, active) stays. Only in the backup -> added with
 *    the backup's code. Only on this device -> stays. activity_log.actor_id of the backup is remapped to the final technician ids, so no row
 *    points at a technician that does not exist or at the wrong one.
 */
export const LOCAL_LOCK_KEYS = ['pin_hash', 'pin_recovery_hash', 'auto_lock_minutes', 'lock_teaser'] as const;
/** Every pin_* key is this device's lock state (hashes + persistent lockout counters): a restore never takes them from the backup, so restoring an old backup cannot reset a lockout. */
const isLocalLockKey = (key: string): boolean => key.startsWith('pin_') || (LOCAL_LOCK_KEYS as readonly string[]).includes(key);

interface Tech { id: number; name: string; pin_hash: string; active: number; created_at: string; updated_at: string }
export interface MergeReport { settingsKept: string[]; merged: number; added: number; localOnly: number; renumbered: number; renamed: string[]; skipped?: string }

/** trim, collapse spaces, drop tashkeel and tatweel, unify alef forms / ya / ta marbuta, Arabic-Indic digits to ASCII, lower case. */
export function normalizeName(name: string): string {
  return name.normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

const hasTable = (db: Db, name: string): boolean => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);

export function mergeLocalLock(staged: Db, local: Db): MergeReport {
  const rep: MergeReport = { settingsKept: [], merged: 0, added: 0, localOnly: 0, renumbered: 0, renamed: [] };
  const tx = staged.transaction(() => {
    // 1. settings: the lock stays exactly as this device has it
    const localKeys = (local.prepare('SELECT key FROM settings').all() as Array<{ key: string }>).map((r) => r.key).filter(isLocalLockKey);
    const stagedKeys = (staged.prepare('SELECT key FROM settings').all() as Array<{ key: string }>).map((r) => r.key).filter(isLocalLockKey);
    for (const key of new Set([...LOCAL_LOCK_KEYS, ...localKeys, ...stagedKeys])) {
      const row = local.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
      if (row) {
        staged.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run(key, row.value);
        rep.settingsKept.push(key);
      } else staged.prepare('DELETE FROM settings WHERE key = ?').run(key);
    }
    // 2. technicians
    if (!hasTable(local, 'technicians')) return;
    if (!hasTable(staged, 'technicians')) { rep.skipped = 'the backup has no technicians table (older schema): technicians not merged'; return; }
    const cols = 'id, name, pin_hash, active, created_at, updated_at';
    const L = local.prepare(`SELECT ${cols} FROM technicians ORDER BY id`).all() as Tech[];
    const S = staged.prepare(`SELECT ${cols} FROM technicians ORDER BY id`).all() as Tech[];
    const claimed = new Map<number, number>();                                  // staged id -> local id
    const taken = new Set<number>();                                            // local ids already matched
    const pair = (same: (s: Tech, l: Tech) => boolean) => {
      for (const s of S) {
        if (claimed.has(s.id)) continue;
        const l = L.find((x) => !taken.has(x.id) && same(s, x));
        if (l) { claimed.set(s.id, l.id); taken.add(l.id); }
      }
    };
    pair((s, l) => s.name.trim().toLowerCase() === l.name.trim().toLowerCase());   // the exact same name first
    pair((s, l) => normalizeName(s.name) === normalizeName(l.name));              // then the same name written differently; one to one, lowest id first

    // final ids: every local technician keeps its id; a backup-only technician keeps its own id unless a local one already uses it
    const localIds = new Set(L.map((l) => l.id));
    let next = Math.max(0, ...L.map((l) => l.id), ...S.map((s) => s.id)) + 1;
    const finalOf = new Map<number, number>();
    const final: Tech[] = [];
    for (const l of L) final.push({ ...l });
    for (const s of S) {
      const l = claimed.get(s.id);
      if (l !== undefined) { finalOf.set(s.id, l); rep.merged++; continue; }
      let id = s.id;
      if (localIds.has(id)) { id = next++; rep.renumbered++; }
      finalOf.set(s.id, id); final.push({ ...s, id }); rep.added++;
    }
    rep.localOnly = L.length - rep.merged;
    // names are unique (NOCASE): a backup-only technician whose name equals a local one (after merging, so only different people) gets a suffix
    const names = new Map<string, number>();
    for (const t of final) {
      const k = t.name.trim().toLowerCase();
      if (names.has(k)) {                                                        // the later row is a backup-only one: it is renamed, the local one keeps its name
        const nn = `${t.name} (من النسخة)`; rep.renamed.push(`${t.name} -> ${nn}`); t.name = nn;
      }
      names.set(t.name.trim().toLowerCase(), t.id);
    }

    // 3. the log: backup ids -> final ids, in ONE statement through a temp map so a swap of ids cannot chain
    if (hasTable(staged, 'activity_log')) {
      // an id in the backup log that matches no technician of the backup cannot be mapped: it becomes the manager's (NULL; the name snapshot stays),
      // so it can never be mistaken for a different technician that happens to own that id here
      staged.exec('UPDATE activity_log SET actor_id = NULL WHERE actor_id IS NOT NULL AND actor_id NOT IN (SELECT id FROM technicians)');
      staged.exec('CREATE TEMP TABLE _tech_map (old_id INTEGER PRIMARY KEY, new_id INTEGER NOT NULL)');
      const ins = staged.prepare('INSERT INTO _tech_map VALUES (?, ?)');
      for (const [o, n] of finalOf) if (o !== n) ins.run(o, n);
      staged.exec('UPDATE activity_log SET actor_id = (SELECT new_id FROM _tech_map WHERE old_id = actor_id) WHERE actor_id IN (SELECT old_id FROM _tech_map)');
      staged.exec('DROP TABLE _tech_map');
    }
    staged.exec('DELETE FROM technicians');
    const put = staged.prepare(`INSERT INTO technicians (${cols}) VALUES (?, ?, ?, ?, ?, ?)`);
    for (const t of final) put.run(t.id, t.name, t.pin_hash, t.active, t.created_at, t.updated_at);
  });
  tx();
  return rep;
}
