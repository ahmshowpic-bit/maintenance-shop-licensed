/**
 * The one place that decides what an error may say on screen.
 *
 * Server messages are already written for the customer (short, formal Arabic), so they pass
 * through. Anything else — a library message, a network code, a raw exception — must never
 * reach the screen: the customer gets one plain sentence and the detail stays in the log.
 */
const ARABIC = /[\u0600-\u06FF]/;
/** Technical fragments that disqualify a message even when it also contains Arabic. */
const TECHNICAL = /fetch[_ ]?failed|failed to fetch|network|econn|enotfound|etimedout|sqlite|constraint|undefined|null|nan\b|typeerror|referenceerror|syntaxerror|http\s?\d{3}|\b\d{3}\b\s*(?:error|failed)|[a-z]+_[a-z_]+|\[[\w| ]+\]|127\.0\.0\.1|localhost|stack|exception/i;

export const GENERIC_ERROR = 'حدث خطأ غير متوقع. حاول مرة أخرى، وإذا تكرر الخطأ أعد تشغيل البرنامج.';

/** A customer-safe sentence for any thrown value. `fallback` replaces the generic sentence. */
export function userErrorText(error: unknown, fallback: string = GENERIC_ERROR): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const text = raw.trim();
  if (!text || !ARABIC.test(text) || TECHNICAL.test(text)) return fallback;
  return text;
}
