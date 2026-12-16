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

/**
 * A restore put another machine's journal in this database. Its instance id must change, or the queue would keep reading
 * from a position that belongs to a journal this device no longer has. Done once, at the first start after the restore.
 */
export async function rotateAfterRestore(db: ADb): Promise<string> {
  return rotateInstance(db);
}

/**
 * The journal stops recording while another device's rows are being written, and the flag that says so is cleared when
 * the apply ends. A program that is closed in the middle of an apply never reaches that line, and every later change on
 * this device would then be written without a journal entry — silent, invisible loss. So the window is closed at every
 * start, before anything else touches the database.
 */
export async function resetJournalWindow(db: ADb): Promise<number> {
  return (await db.run('UPDATE sync_state SET applying = 0 WHERE id = 1 AND applying <> 0')).changes;
}
