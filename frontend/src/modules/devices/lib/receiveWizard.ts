import type { CreateRepairInput, CustomerBrief } from '@shared/types/repairs';
import { formatEgp, type Piastres } from '@/lib/money';

/**
 * «استلام جهاز جديد» as a step-by-step wizard (same steps, rules and payload as the Android app).
 * Everything that can be decided without the screen lives here as pure functions, so it is tested without a browser.
 */
export const STEP_NAMES = ['الهاتف', 'اسم العميل', 'الجهاز', 'العطل', 'العربون', 'المراجعة'] as const;
export const STEP_COUNT = STEP_NAMES.length;
export const STEP_PHONE = 0, STEP_NAME = 1, STEP_MODEL = 2, STEP_PROBLEM = 3, STEP_DEPOSIT = 4, STEP_REVIEW = 5;
export const MIN_LOOKUP_DIGITS = 8;
export const LOOKUP_DELAY_MS = 250;

/** Ready-made faults (same list as the classic form). One tap adds it to the box, tapping again removes it. */
export const COMMON_PROBLEMS = ['شاشة', 'بطارية', 'مش بيشحن', 'سوكت', 'مايك', 'سماعة المكالمات', 'صوت (سبيكر)', 'سوفت وير', 'فورمات', 'تعليق / بطء', 'ماء / رطوبة', 'كاميرا', 'ويفي / شبكة', 'بصمة', 'لا يعمل'];
export const SEP = ' + ';

export const MSG = {
  nameRequired: 'اسم العميل مطلوب',
  clipboardEmpty: 'الحافظة مفيهاش رقم',
  clipboardDenied: 'تعذّر قراءة الحافظة، اضغط Ctrl+V',
  searching: 'جارٍ البحث…',
  notRegistered: 'العميل غير مسجَّل بهذا الرقم، اكتب الاسم في الخطوة التالية',
  searchFailed: 'تعذّر البحث عن الرقم الآن، تقدر تكمل وهيتم التحقق عند الحفظ',
  waitSearch: 'لحظة، جارٍ البحث عن رقم الهاتف…',
  registeredHint: 'عميل مسجَّل بهذا الرقم، الاسم مُعبّأ تلقائياً',
} as const;

const AR = '٠١٢٣٤٥٦٧٨٩', FA = '۰۱۲۳۴۵۶۷۸۹';
/** "٠١١٤…" / "۰۱۱۴…" → "0114…" and digits only (the same cleaning the server applies before comparing phones). */
export const phoneDigits = (s: string): string =>
  s.replace(/[٠-٩]/g, (d) => String(AR.indexOf(d))).replace(/[۰-۹]/g, (d) => String(FA.indexOf(d))).replace(/\D/g, '');

/** Faults are separated by « + », the Arabic comma or a comma. */
export const splitProblems = (s: string): string[] => s.split(/\s*[+،,]\s*/).map((x) => x.trim()).filter(Boolean);
export function toggleProblem(problem: string, p: string): string {
  const parts = splitProblems(problem);
  return (parts.includes(p) ? parts.filter((x) => x !== p) : [...parts, p]).join(SEP);
}

export interface WizardState {
  phone: string; name: string;
  /** The name currently in the box was filled by the phone lookup (so only that name may be taken back when the phone changes). */
  autoName: string | null;
  /** A customer the wizard was opened for («جهاز جديد لنفس العميل»): linked by id until the phone or the name changes. */
  linked: CustomerBrief | null;
  model: string; problem: string;
  /** The deposit in piastres; null = none / skipped. */
  deposit: Piastres | null;
  notes: string; noteOpen: boolean;
}
export const emptyWizard = (): WizardState => ({ phone: '', name: '', autoName: null, linked: null, model: '', problem: '', deposit: null, notes: '', noteOpen: false });
export const wizardFor = (customer: CustomerBrief | null): WizardState =>
  customer ? { ...emptyWizard(), phone: customer.phone ?? '', name: customer.name, linked: customer } : emptyWizard();
/** A wizard opened for a known customer starts at the device step (the customer is already known). */
export const startStep = (customer: CustomerBrief | null): number => (customer ? STEP_MODEL : STEP_PHONE);

export const linkedIntact = (s: WizardState): boolean =>
  !!s.linked && s.name === s.linked.name && phoneDigits(s.phone) === phoneDigits(s.linked.phone ?? '');

/** Only a customer whose WHOLE number equals the typed one counts: a partial number never links anybody. */
export function findMatch<T extends { phone: string | null }>(digits: string, debounced: string, rows: T[] | undefined): T | null {
  if (digits.length < MIN_LOOKUP_DIGITS || digits !== debounced || !rows) return null;
  return rows.find((c) => phoneDigits(c.phone ?? '') === digits) ?? null;
}

/**
 * The lookup result arrived / the number changed. A matching customer fills (and locks) the name; when the number stops matching,
 * only the name WE filled is taken back: a name typed by hand stays.
 */
export function applyMatch(s: WizardState, match: { name: string } | null): WizardState {
  if (linkedIntact(s)) return s;
  if (match) return s.name === match.name ? s : { ...s, name: match.name, autoName: match.name };
  if (s.autoName !== null) return { ...s, name: s.name === s.autoName ? '' : s.name, autoName: null };
  return s;
}
/** «عميل آخر؟»: forget the registered customer (phone and name cleared) and go back to the phone step. */
export const otherCustomer = (s: WizardState): WizardState => ({ ...s, phone: '', name: '', autoName: null, linked: null });

export type LookupView =
  | { kind: 'none' }
  | { kind: 'registered'; name: string }
  | { kind: 'searching' }
  | { kind: 'not-registered' }
  | { kind: 'error' };
export function lookupView(a: { s: WizardState; match: { name: string } | null; debounced: string; fetching: boolean; failed: boolean }): LookupView {
  const digits = phoneDigits(a.s.phone);
  if (linkedIntact(a.s) && a.s.linked) return { kind: 'registered', name: a.s.linked.name };
  if (digits.length < MIN_LOOKUP_DIGITS) return { kind: 'none' };
  if (a.match) return { kind: 'registered', name: a.match.name };
  if (digits !== a.debounced || a.fetching) return { kind: 'searching' };
  return a.failed ? { kind: 'error' } : { kind: 'not-registered' };
}

/** The name box is read-only while a registered customer (found or linked) owns it. */
export const nameLocked = (s: WizardState, match: unknown): boolean => !!match || linkedIntact(s);

/** Can the owner leave this step forward? (Back never needs a check.) */
export function stepError(step: number, s: WizardState): string | null {
  if (step === STEP_NAME && !s.name.trim()) return MSG.nameRequired;
  return null;
}

/** Deposit actually recorded: only an amount above zero counts. */
export const depositOf = (s: Pick<WizardState, 'deposit'>): Piastres | null => (s.deposit !== null && s.deposit > 0 ? s.deposit : null);

/** What the server receives (CreateRepairInput). A deposit is sent as paidNow; no price is ever invented. */
export function toPayload(s: WizardState, matchedId: number | null): CreateRepairInput {
  const digits = phoneDigits(s.phone);
  const phone = s.phone.trim() ? digits || s.phone.trim() : '';
  const deposit = depositOf(s);
  return {
    customer: linkedIntact(s) && s.linked ? { id: s.linked.id } : matchedId !== null ? { id: matchedId } : { name: s.name.trim(), ...(phone ? { phone } : {}) },
    deviceType: 'موبايل',
    deviceModel: s.model.trim() || null,
    problem: s.problem.trim() || null,
    status: 'in_repair',
    notes: s.notes.trim() || null,
    ...(deposit !== null ? { paidNow: deposit } : {}),
  };
}

/** Why saving must wait, or null when it can go ahead. */
export function saveBlock(s: WizardState, v: { debounced: string; fetching: boolean }): string | null {
  if (!s.name.trim()) return MSG.nameRequired;
  const digits = phoneDigits(s.phone);
  if (digits.length >= MIN_LOOKUP_DIGITS && !linkedIntact(s) && (digits !== v.debounced || v.fetching)) return MSG.waitSearch;
  return null;
}

/** Read-only review table. */
export function reviewRows(s: WizardState): Array<{ label: string; value: string; ltr?: boolean }> {
  const dash = '—';
  const deposit = depositOf(s);
  return [
    { label: 'العميل', value: s.name.trim() || dash },
    { label: 'الهاتف', value: phoneDigits(s.phone) || dash, ltr: true },
    { label: 'الجهاز', value: s.model.trim() || dash, ltr: true },
    { label: 'العطل', value: s.problem.trim() || dash },
    { label: 'العربون', value: deposit !== null ? formatEgp(deposit) : dash },
  ];
}
export const hasInput = (s: WizardState): boolean => !!(s.phone.trim() || s.name.trim() || s.model.trim() || s.problem.trim() || s.deposit || s.notes.trim());
