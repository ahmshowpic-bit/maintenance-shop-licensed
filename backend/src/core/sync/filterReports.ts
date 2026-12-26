import type { ADb } from '../database/adb';
import type { ChangeDocument } from './firestoreClient';
import type { DeviceRole } from './protocol';

/** Keep the existing unique (table, remote id) report key; append a filter reason only once per distinct reason. */
export async function reportFilteredChanges(
  db: ADb, peer: DeviceRole, docs: ChangeDocument[], generation: number, peerUid: string,
): Promise<number> {
  let recorded = 0;
  for (const doc of docs) {
    const reasons: string[] = [];
    if (doc.protocol !== 2) reasons.push('protocol');
    if (doc.generation > generation) reasons.push('generation');
    if (peerUid && doc.authorUid !== peerUid) reasons.push('device identity');
    if (!reasons.length) continue;
    const detail = `تم تجاهل تحديث من الجهاز الآخر بعد فحص توافق المزامنة. الجدول=${doc.tbl}، رقم الصف=${doc.rowId}، السبب=${reasons.join(' و')}، الجهاز=${peer}.`;
    const result = await db.run(
      `INSERT INTO sync_report (tbl, remote_id, peer, detail)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(tbl, remote_id) DO UPDATE SET
         peer = excluded.peer,
         detail = sync_report.detail || char(10) || excluded.detail,
         at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
         seen_at = NULL
       WHERE instr(sync_report.detail, excluded.detail) = 0`,
      doc.tbl, doc.rowId, peer, detail,
    );
    if (result.changes) recorded++;
  }
  return recorded;
}
