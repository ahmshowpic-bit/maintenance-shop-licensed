/**
 * «تعذّر الإصلاح» is not a column: it is a delivery whose LAST status-history line starts with this text (the same text the
 * frontend writes in devices/components/FailedRepairDialog.tsx → failedNote). Deriving it from the history means every device
 * that was ever handed back unrepaired shows as such everywhere, old ones included, and a device that is reopened stops being one.
 */
export const FAILED_NOTE_PREFIX = 'تعذّر الإصلاح';

/** SQL expression (0 / 1) for «delivered without being repaired»; `alias` is the repairs table alias in the query. */
export const isFailedSql = (alias: string): string =>
  `COALESCE((SELECT h.to_status = 'delivered' AND h.note LIKE '${FAILED_NOTE_PREFIX}%' FROM repair_status_history h WHERE h.repair_id = ${alias}.id ORDER BY h.id DESC LIMIT 1), 0)`;
