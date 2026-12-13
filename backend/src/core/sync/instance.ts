/**
 * The id of this device's journal. Every packet carries it and every ack echoes it, so an ack written for a journal that
 * no longer exists (before a reinstall or a restore) is refused instead of marking new work as delivered.
 */
import type { ADb } from '../database/adb';

export async function ensureInstance(db: ADb): Promise<string> {
  const row = await db.get<{ instance: string | null }>('SELECT instance FROM sync_state WHERE id = 1');
  if (row?.instance) return row.instance;
  const fresh = await db.get<{ instance: string }>("SELECT lower(hex(randomblob(16))) AS instance");
  await db.run('UPDATE sync_state SET instance = ? WHERE id = 1', fresh!.instance);
  return fresh!.instance;
}

/** After the database is replaced (a restore): the journal is a different one, so its id must change too. */
export async function rotateInstance(db: ADb): Promise<string> {
  const fresh = await db.get<{ instance: string }>("SELECT lower(hex(randomblob(16))) AS instance");
  await db.run('UPDATE sync_state SET instance = ? WHERE id = 1', fresh!.instance);
  return fresh!.instance;
}
