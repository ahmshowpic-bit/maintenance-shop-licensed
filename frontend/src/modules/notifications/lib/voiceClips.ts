/**
 * The voice of the alerts is a set of short pre-recorded clips (frontend/public/voice/<key>.mp3, made once by `npm run gen:voice`)
 * that the app chains into a sentence. That way it speaks on every PC, offline, with no Windows voice or setting involved.
 * This file is the single source of truth: the text of every clip, and the pure functions that turn numbers into clip keys.
 */

export type ClipKey = string;
/** Not a recording: a short silence between two sentences. */
export const PAUSE: ClipKey = '~pause';

const UNITS = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة'];
const TEENS: Record<number, string> = { 11: 'أحد عشر', 12: 'اثنا عشر', 13: 'ثلاثة عشر', 14: 'أربعة عشر', 15: 'خمسة عشر', 16: 'ستة عشر', 17: 'سبعة عشر', 18: 'ثمانية عشر', 19: 'تسعة عشر' };
const TENS: Record<number, string> = { 20: 'عشرون', 30: 'ثلاثون', 40: 'أربعون', 50: 'خمسون', 60: 'ستون', 70: 'سبعون', 80: 'ثمانون', 90: 'تسعون' };

/** Masculine number words (the things we count — أجهزة، عملاء، أيام — are all masculine plurals), 3…100. */
export function numberWords(n: number): string {
  if (n <= 10) return UNITS[n] ?? '';
  if (n <= 19) return TEENS[n] ?? '';
  if (n === 100) return 'مائة';
  const tens = Math.floor(n / 10) * 10;
  const unit = n % 10;
  return unit === 0 ? (TENS[tens] ?? '') : `${UNITS[unit]} و${TENS[tens]}`;
}

export const MAX_SPOKEN_NUMBER = 100;
const numKey = (n: number): ClipKey => (n > MAX_SPOKEN_NUMBER ? 'n_over' : `n_${n}`);

/** Every clip: key → the Arabic text that is recorded for it. */
export const CLIPS: Record<ClipKey, string> = {
  alert: 'تنبيه',
  dev_1: 'جهاز واحد', dev_2: 'جهازان', dev_few: 'أجهزة', dev_many: 'جهازًا',
  late_1: 'متأخر', late_2: 'متأخران', late_n: 'متأخرة',
  ready_1: 'جاهز', ready_2: 'جاهزان', ready_n: 'جاهزة',
  in_repair: 'قيد الإصلاح',
  waiting: 'في انتظار العميل',
  cust_1: 'عميل واحد عليه مبلغ', cust_2: 'عميلان عليهما مبالغ', cust_few: 'عملاء عليهم مبالغ', cust_many: 'عميلًا عليهم مبالغ',
  owed: 'مستحقة للمحل',
  n_over: 'أكثر من مائة',
};
for (let n = 3; n <= MAX_SPOKEN_NUMBER; n++) CLIPS[`n_${n}`] = numberWords(n);

/** «جهاز واحد» / «جهازان» / «ثلاثة أجهزة» / «أحد عشر جهازًا» — same rule as the on-screen text. */
function counted(n: number, prefix: string): ClipKey[] {
  if (n === 1) return [`${prefix}_1`];
  if (n === 2) return [`${prefix}_2`];
  return [numKey(n), n <= 10 ? `${prefix}_few` : `${prefix}_many`];
}

export const devicesClips = (n: number): ClipKey[] => counted(n, 'dev');
export const customersClips = (n: number): ClipKey[] => counted(n, 'cust');
export const adjClips = (n: number, kind: 'late' | 'ready'): ClipKey[] => [n === 1 ? `${kind}_1` : n === 2 ? `${kind}_2` : `${kind}_n`];
