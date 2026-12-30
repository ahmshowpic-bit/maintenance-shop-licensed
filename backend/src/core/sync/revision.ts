/**
 * «إعادة الإرسال آمنة بالتصميم» — a re-send is judged by a revision, not by hope.
 *
 * Yesterday's failure had one shape: a row was re-sent, arrived, and changed nothing, then came back on the next pass, for
 * six hours. The repair relied on an ack that can be wrong, and on a partial document that says «only these fields moved».
 * The fix is to make a re-send a full row carrying its revision, and to make the receiver decide from that revision alone:
 *
 *   same   — we already hold this revision: it is a duplicate, discard it, touch nothing.
 *   stale  — we hold a newer revision: discard it, the newer one wins.
 *   newer  — apply it.
 *
 * A revision is (at, seq, device): the moment the change was made, the change's own monotonic sequence on the device that
 * made it, and that device. `at` orders changes made on different devices; `seq` breaks ties inside one device and makes the
 * order total without needing a shared clock. Nothing here reads the database or the network: it is the decision, so it can
 * be proven on its own and reused by the merge path on both platforms.
 */
export interface Revision {
  /** ISO timestamp of the change, as the change document carries it. */
  at: string;
  /** The change's sequence number on the device that made it. */
  seq: number;
  /** 'pc' or 'android'. */
  device: string;
}

export type RevisionVerdict = 'same' | 'stale' | 'newer';

const time = (r: Revision): number => {
  const t = Date.parse(r.at);
  return Number.isFinite(t) ? t : 0;
};

/**
 * Compare an incoming revision with the one this device already applied for the same row.
 *
 * `held` is null when this device has never applied a revision for the row — anything incoming is newer than nothing.
 * An unparseable timestamp is treated as the epoch, so a malformed change can never outrank a real one.
 */
export function compareRevision(incoming: Revision, held: Revision | null): RevisionVerdict {
  if (!held) return 'newer';
  const a = time(incoming), b = time(held);
  if (a < b) return 'stale';
  if (a > b) return 'newer';
  // Same moment: the sequence decides, and the device name only breaks a tie between two devices' equal sequences.
  if (incoming.device === held.device) return incoming.seq === held.seq ? 'same' : incoming.seq < held.seq ? 'stale' : 'newer';
  if (incoming.seq < held.seq) return 'stale';
  if (incoming.seq > held.seq) return 'newer';
  return incoming.device === held.device ? 'same' : 'newer';
}

/** What the receiver does with a change, in one word, for the diagnostics line. */
export function revisionAction(verdict: RevisionVerdict): 'discard-duplicate' | 'discard-stale' | 'apply' {
  return verdict === 'same' ? 'discard-duplicate' : verdict === 'stale' ? 'discard-stale' : 'apply';
}
