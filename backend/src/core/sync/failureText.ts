/**
 * What the card says when an exchange or the feed fails.
 *
 * A network drop is not a terminal state and «fetch failed» is a developer message, not an answer: he read it on the card
 * and could not tell whether his work had been lost. So a failure is classified once, here, and the card gets a sentence in
 * Arabic that says what happened and what the app is doing about it. The raw text is kept for the log only.
 *
 * The rule for the raw text: it never reaches the screen, whatever the library decided to call the error.
 */
export type FailureKind = 'offline' | 'session' | 'not-authorised' | 'quota' | 'other';

const OFFLINE = /fetch failed|failed to fetch|networkerror|network request failed|network error|enotfound|econnrefused|econnreset|econnaborted|etimedout|err_internet_disconnected|err_network|err_name_not_resolved|offline|unavailable|timed out|timeout/i;
// A Firestore rules 403 is an authorisation/generation fence, not proof the
// Google grant expired; labelling it expired sent the owner to re-link while
// linked + reconciling + phone-connected. Only real auth failure is session.
const NOT_AUTHORISED = /permission-denied|permission_denied|unauthenticated|unauthorized|\b40[13]\b/i;
// Google's own refusal when the day's allowance is spent: 429 RESOURCE_EXHAUSTED. It used to fall into «other» and
// reach the card as «تعذّرت إتمام المزامنة», which told him nothing and hid the one fact that mattered — nothing is
// wrong with his data or his account, and nothing he does will make it move until the allowance comes back.
const QUOTA = /429|resource[_ ]exhausted|quota exceeded|quota_exceeded|too many requests/i;
const SESSION = /invalid_grant|auth\/(?:user-token-expired|invalid-user-token|user-disabled|user-not-found|requires-recent-login|invalid-credential)/i;
const ARABIC = /[\u0600-\u06FF]/;

/** Which kind of failure this is. A dropped connection and a lost session need different sentences. */
export const failureKind = (e: unknown): FailureKind => {
  const raw = typeof e === 'string'
    ? e
    : `${(e as { code?: unknown })?.code ?? ''} ${(e as Error)?.message ?? ''} ${(e as { name?: unknown })?.name ?? ''}`;
  if (QUOTA.test(raw)) return 'quota';
  if (OFFLINE.test(raw)) return 'offline';
  if (NOT_AUTHORISED.test(raw)) return 'not-authorised';
  if (SESSION.test(raw)) return 'session';
  return 'other';
};

/** The developer text, for a log line. Never the card. */
export const failureDetail = (e: unknown): string =>
  String((e as { code?: string })?.code ? `${(e as { code?: string }).code}: ${(e as Error)?.message ?? ''}` : (e as Error)?.message ?? e).slice(0, 200);

/**
 * The sentence the card shows. Anything already written in his words is passed through unchanged: the app's own errors
 * (the Drive link, the missing config) are Arabic and more specific than a generic line.
 */
export const failureText = (e: unknown): string => {
  switch (failureKind(e)) {
    case 'offline':
      return 'انقطع الاتصال بالإنترنت. عملك محفوظ، وستتم المزامنة تلقائيًا عند عودة الاتصال.';
    case 'session':
      return 'انتهت جلسة حساب Google. أعد ربط الحساب من بطاقة المزامنة.';
    case 'not-authorised':
      return 'لم تكتمل المزامنة بعد. عملك محفوظ، وستُعاد المحاولة تلقائيًا دون إعادة ربط الحساب.';
    case 'quota':
      return 'خلصت حصة المزامنة مع جوجل دلوقتي. عملك محفوظ على الجهاز زي ما هو، والبرنامج هيحاول تاني لوحده بعد شوية — مش محتاج تعمل حاجة.';
    default: {
      const raw = String((e as Error)?.message ?? e ?? '').trim();
      return raw && ARABIC.test(raw) && !/[a-z]+_[a-z_]+|\[|sqlite|constraint/i.test(raw) ? raw : 'تعذّرت إتمام المزامنة. عملك محفوظ، وستُعاد المحاولة تلقائيًا.';
    }
  }
};

/**
 * A rules refusal, named. A refused write is silent from the outside — it looks exactly like «nothing happened» — so the
 * three facts that identify it travel together: the document that was refused, the generation this device wrote under, and
 * the generation the shop is actually on. The export carries this line; the card never does.
 */
export const rulesRefusalLine = (path: string, usedGeneration: number, shopGeneration: number | null): string =>
  `rules-refused ${path} generation=${usedGeneration} shop-generation=${shopGeneration ?? 'unknown'}`;
