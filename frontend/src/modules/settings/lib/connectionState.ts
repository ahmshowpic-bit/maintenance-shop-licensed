/**
 * What the sync card says about the CONNECTION, not about the attempt.
 *
 * His complaint: «ليه المزامنه في حاله محاوله الاتصال دايما ليه مش مستقرة متصل فقط طالما الاتنين متوصلين بنت» — why does it
 * always read «trying to connect» when both devices are online? The card was describing the current tick: between ticks
 * there is no attempt in flight, so it fell back to "trying", flickering every few seconds.
 *
 * The rule now:
 *   - «متصل» is the resting state whenever the last exchange SUCCEEDED and was recent. It persists between ticks.
 *   - «بيحاول» appears only after a failure, while it is retrying, and it carries the reason.
 *   - «متوقف» is a real stop (disconnected, fenced, locked) and carries its reason.
 * The last successful exchange time travels with the state, so "connected" is evidenced rather than asserted.
 */

export type ConnectionKind = 'connected' | 'trying' | 'stopped';

export interface ConnectionState {
  kind: ConnectionKind;
  /** the heading he reads: «متصل», «بيحاول», «متوقف» */
  title: string;
  /** one plain sentence: what happened, or what will happen next */
  text: string;
  /** the named reason, when there is one (machine words are never shown raw) */
  reason: string | null;
  /** the last successful exchange, which is what makes «متصل» a fact */
  lastSuccessAt: string | null;
}

export interface ConnectionInput {
  nowMs: number;
  /** the last exchange that finished with nothing failed */
  lastSuccessAt: string | null;
  /** the last exchange that failed, and why */
  lastFailureAt: string | null;
  failureReason: string | null;
  /** a real stop, with its reason: disconnected by him, fenced to another computer, license locked */
  stoppedReason: string | null;
  /** how long a success keeps reading as «متصل» */
  recentMs?: number;
}

/** A success this recent is the connection's current state; it is not "stale" just because a tick is between attempts. */
export const CONNECTED_RECENT_MS = 30 * 60_000;

const REASONS: Record<string, string> = {
  'no-session': 'الحساب غير مرتبط بهذا الجهاز.',
  'no-config': 'المزامنة غير مهيأة في هذه النسخة.',
  disconnected: 'المزامنة موقوفة من إعداداتك.',
  fenced: 'المحل مربوط بحاسوب آخر.',
  locked: 'المزامنة غير مشمولة في الترخيص الحالي.',
  'exchange-failed': 'تعذّر التبادل مع الجهاز الآخر، وستُعاد المحاولة تلقائيًا.',
  'publish-failed': 'تعذّر تجهيز البيانات للجهاز الآخر، وستُعاد المحاولة تلقائيًا.',
  'peer-ahead': 'الجهاز الآخر عليه تغييرات لم تصل بعد، وسيُطلب منه إرسالها.',
  'mismatch-unexplained': 'لم تتطابق بيانات الجهازين بعد، وستُعاد المحاولة على فترات.',
  'first-exchange': 'لم يتم تبادل مع الجهاز الآخر بعد.',
};

const sentence = (reason: string | null): string => (reason ? REASONS[reason] ?? REASONS['exchange-failed']! : REASONS['exchange-failed']!);

export function connectionStateOf(i: ConnectionInput): ConnectionState {
  const last = i.lastSuccessAt;
  const lastMs = last ? Date.parse(last) : Number.NaN;
  if (i.stoppedReason) {
    return { kind: 'stopped', title: 'متوقف', text: sentence(i.stoppedReason), reason: i.stoppedReason, lastSuccessAt: last };
  }
  const failedMs = i.lastFailureAt ? Date.parse(i.lastFailureAt) : Number.NaN;
  const failedAfterSuccess = Number.isFinite(failedMs) && (!Number.isFinite(lastMs) || failedMs > lastMs);
  if (failedAfterSuccess) {
    return { kind: 'trying', title: 'بيحاول', text: sentence(i.failureReason), reason: i.failureReason ?? 'exchange-failed', lastSuccessAt: last };
  }
  const recent = Number.isFinite(lastMs) && i.nowMs - lastMs <= (i.recentMs ?? CONNECTED_RECENT_MS);
  if (recent) {
    // Between ticks there is no attempt: the connection is still the last success, and it says when.
    return { kind: 'connected', title: 'متصل', text: '', reason: null, lastSuccessAt: last };
  }
  if (Number.isFinite(lastMs)) {
    // Succeeded once, but not recently: that is a stale connection, and it says so without pretending to try.
    return { kind: 'trying', title: 'بيحاول', text: REASONS['exchange-failed']!, reason: 'exchange-failed', lastSuccessAt: last };
  }
  return { kind: 'trying', title: 'بيحاول', text: REASONS['first-exchange']!, reason: 'first-exchange', lastSuccessAt: last };
}
