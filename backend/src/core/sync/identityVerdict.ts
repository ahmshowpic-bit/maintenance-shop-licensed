/**
 * Whose identity does the server think this computer has, and what can this installation prove about itself?
 *
 * On 1 Jan the computer could read everything and write nothing: `firestore POST 403 PERMISSION_DENIED` on every change
 * and on the pass's own digest. The rules allow a write only when the token's uid IS `control.pcUid`, and this
 * installation's uid had silently changed underneath it — `deviceAuth.ts` mints a new anonymous identity when the refresh
 * token is gone. Nothing could heal it, because healing is a write.
 *
 * This decides, from what the device holds locally, which of three situations it is in — and it never guesses. It is a
 * pure function so the decision can be proven without a server.
 */
export type IdentityBranch =
  /** the control names this installation's current uid: writes should be allowed */
  | 'match'
  /** the control names no computer, or the shop account: claiming it back is safe and needs nothing from him */
  | 'claimable'
  /** the control names an identity this installation used to have: it can PROVE it was its own, but needs re-linking */
  | 'rotated'
  /** the control names some other device: never steal it */
  | 'another-device'
  /** the control could not be read */
  | 'unknown';

export interface IdentityFacts {
  controlPcUid: string | null;
  /** the uid this installation authenticates as now */
  deviceUid: string | null;
  /** the uid this installation held before it rotated, if it kept one (sync_bootstrap.device_uid) */
  previousUid?: string | null;
  /** the shop (Google) account's own uid */
  shopUid?: string | null;
}

export function identityBranch(f: IdentityFacts): IdentityBranch {
  const control = (f.controlPcUid ?? '').trim();
  if (control === '') return f.controlPcUid === null ? 'unknown' : 'claimable';
  const mine = (f.deviceUid ?? '').trim();
  const prev = (f.previousUid ?? '').trim();
  const shop = (f.shopUid ?? '').trim();
  if (mine && control === mine) return 'match';
  if (shop && control === shop) return 'claimable';
  if (prev && control === prev && (!mine || prev !== mine)) return 'rotated';
  return 'another-device';
}

/** What he reads, in his words. No uids, no jargon, and never a question he cannot answer. */
export function identitySentence(branch: IdentityBranch): string {
  switch (branch) {
    case 'match':
      return 'الاتصال بالحساب سليم.';
    case 'claimable':
      return 'البرنامج هيعيد ربط المحل بالجهاز ده تلقائيًا، ومش محتاج تعمل حاجة.';
    case 'rotated':
      return 'الجهاز ده فقد هويته اللي كان مسجّل بيها، ومحتاج يتربط تاني مرة واحدة. بياناتك على الجهاز زي ما هي، ومفيش حاجة هتتمسح.';
    case 'another-device':
      return 'المحل مسجّل على جهاز كمبيوتر تاني، فالجهاز ده مش هيكتب عليه. لو ده مش مقصود، افصل الجهاز التاني واربط ده.';
    default:
      return 'مش قادر أقرا حالة الاتصال دلوقتي. هجرب تاني لوحدي.';
  }
}
