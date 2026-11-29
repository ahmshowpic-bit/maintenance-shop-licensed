import { afterEach, describe, expect, it } from 'vitest';
import { getReceiveMode, setReceiveMode } from '../src/lib/receiveMode';
import {
  applyMatch, depositOf, emptyWizard, findMatch, linkedIntact, lookupView, nameLocked, otherCustomer, phoneDigits, reviewRows, saveBlock, splitProblems, startStep,
  STEP_COUNT, STEP_NAME, stepError, toggleProblem, toPayload, wizardFor, MSG, type WizardState,
} from '../src/modules/devices/lib/receiveWizard';

const st = (p: Partial<WizardState> = {}): WizardState => ({ ...emptyWizard(), ...p });
const cust = { id: 7, name: 'محمد عبدالله', phone: '01145194588' };

describe('phone cleaning', () => {
  it('Arabic-Indic, Persian, mixed and punctuated numbers become plain digits', () => {
    expect(phoneDigits('٠١١٤٥١٩٤٥٨٨')).toBe('01145194588');
    expect(phoneDigits('۰۱۱۴۵۱۹۴۵۸۸')).toBe('01145194588');
    expect(phoneDigits('0114 519-4588')).toBe('01145194588');
    expect(phoneDigits('+20 114 519 4588')).toBe('201145194588');
    expect(phoneDigits('٠١١٤٥ 19٤٥٨٨')).toBe('01145194588');
    expect(phoneDigits('abc')).toBe('');
    expect(phoneDigits('')).toBe('');
  });
});

describe('problem chips', () => {
  it('splits on +, the Arabic comma and the comma, dropping empties', () => {
    expect(splitProblems('شاشة + بطارية')).toEqual(['شاشة', 'بطارية']);
    expect(splitProblems('شاشة، بطارية,سوكت')).toEqual(['شاشة', 'بطارية', 'سوكت']);
    expect(splitProblems(' + ، ,')).toEqual([]);
    expect(splitProblems('')).toEqual([]);
  });
  it('toggle adds with « + » and removes again; typed text keeps its other parts', () => {
    expect(toggleProblem('', 'شاشة')).toBe('شاشة');
    expect(toggleProblem('شاشة', 'بطارية')).toBe('شاشة + بطارية');
    expect(toggleProblem('شاشة + بطارية', 'شاشة')).toBe('بطارية');
    expect(toggleProblem('شاشة، تعليق غريب', 'سوكت')).toBe('شاشة + تعليق غريب + سوكت');
    expect(toggleProblem('شاشة', 'شاشة')).toBe('');
  });
});

describe('customer lookup rules', () => {
  const rows = [{ name: 'جزئي', phone: '0114519458' }, cust];
  it('only a WHOLE-number match counts, and only 8+ digits that finished debouncing', () => {
    expect((findMatch('01145194588', '01145194588', rows) as { id?: number } | null)?.id).toBe(7);
    expect(findMatch('0114519458', '0114519458', [cust])).toBeNull();            // partial number never links
    expect(findMatch('0114519', '0114519', rows)).toBeNull();                    // under 8 digits
    expect(findMatch('01145194588', '0114519458', rows)).toBeNull();             // debounce not settled
    expect(findMatch('01145194588', '01145194588', undefined)).toBeNull();
    expect(findMatch('01145194588', '01145194588', [{ name: 'ar', phone: '٠١١٤٥١٩٤٥٨٨' }])).not.toBeNull();   // stored with Arabic digits
  });
  it('a match fills and locks the name', () => {
    const s = applyMatch(st({ phone: '01145194588' }), cust);
    expect(s.name).toBe('محمد عبدالله'); expect(s.autoName).toBe('محمد عبدالله');
    expect(nameLocked(s, cust)).toBe(true); expect(nameLocked(s, null)).toBe(false);
  });
  it('number changes after an auto-filled name: ONLY the auto-filled name is cleared', () => {
    const filled = applyMatch(st({ phone: '01145194588' }), cust);
    const cleared = applyMatch({ ...filled, phone: '0114519458' }, null);
    expect(cleared.name).toBe(''); expect(cleared.autoName).toBeNull();
    const typedAfter = applyMatch({ ...filled, name: 'اسم كتبته', autoName: null }, null);   // owner typed his own name
    expect(typedAfter.name).toBe('اسم كتبته');
    expect(applyMatch(st({ name: 'يدوي' }), null).name).toBe('يدوي');                          // never filled: untouched
    expect(applyMatch(st({ name: 'محمد عبدالله' }), cust).autoName).toBeNull();               // same name typed by hand stays "hand-typed"
  });
  it('«عميل آخر؟» clears phone, name, auto-name and the link', () => {
    const s = otherCustomer({ ...wizardFor(cust), model: 'A12' });
    expect([s.phone, s.name, s.autoName, s.linked]).toEqual(['', '', null, null]); expect(s.model).toBe('A12');
  });
  it('opened for a known customer: starts at the device step and stays linked until phone or name change', () => {
    expect(startStep(cust)).toBe(2); expect(startStep(null)).toBe(0);
    const s = wizardFor(cust);
    expect(linkedIntact(s)).toBe(true); expect(nameLocked(s, null)).toBe(true);
    expect(toPayload(s, null).customer).toEqual({ id: 7 });
    expect(linkedIntact({ ...s, phone: '01145194589' })).toBe(false);
    expect(linkedIntact({ ...s, name: 'غيره' })).toBe(false);
    expect(toPayload({ ...s, name: 'غيره' }, null).customer).toEqual({ name: 'غيره', phone: '01145194588' });
    expect(linkedIntact({ ...s, phone: '٠١١٤٥١٩٤٥٨٨' })).toBe(true);
  });
  it('the bar: nothing under 8 digits, searching until the lookup settles, then registered / not registered / error', () => {
    const base = { match: null, debounced: '', fetching: false, failed: false };
    expect(lookupView({ ...base, s: st({ phone: '0114' }) }).kind).toBe('none');
    expect(lookupView({ ...base, s: st({ phone: '01145194588' }), debounced: '0114519' }).kind).toBe('searching');
    expect(lookupView({ ...base, s: st({ phone: '01145194588' }), debounced: '01145194588', fetching: true }).kind).toBe('searching');
    expect(lookupView({ ...base, s: st({ phone: '01145194588' }), debounced: '01145194588' }).kind).toBe('not-registered');
    expect(lookupView({ ...base, s: st({ phone: '01145194588' }), debounced: '01145194588', failed: true }).kind).toBe('error');
    expect(lookupView({ ...base, s: st({ phone: '01145194588' }), debounced: '01145194588', match: cust })).toEqual({ kind: 'registered', name: 'محمد عبدالله' });
  });
});

describe('steps and saving', () => {
  it('has the six Android steps', () => { expect(STEP_COUNT).toBe(6); });
  it('only the name step blocks Next; empty / blank names are refused', () => {
    expect(stepError(STEP_NAME, st({ name: '' }))).toBe(MSG.nameRequired);
    expect(stepError(STEP_NAME, st({ name: '   ' }))).toBe(MSG.nameRequired);
    expect(stepError(STEP_NAME, st({ name: 'س' }))).toBeNull();
    for (const step of [0, 2, 3, 4, 5]) expect(stepError(step, st())).toBeNull();      // phone, model, problem, deposit are optional
  });
  it('save is refused for an empty name, and while a search for a full number is running', () => {
    const idle = { debounced: '', fetching: false };
    expect(saveBlock(st(), idle)).toBe(MSG.nameRequired);
    expect(saveBlock(st({ name: 'أ' }), idle)).toBeNull();
    expect(saveBlock(st({ name: 'أ', phone: '01145194588' }), { debounced: '0114519', fetching: false })).toBe(MSG.waitSearch);
    expect(saveBlock(st({ name: 'أ', phone: '01145194588' }), { debounced: '01145194588', fetching: true })).toBe(MSG.waitSearch);
    expect(saveBlock(st({ name: 'أ', phone: '01145194588' }), { debounced: '01145194588', fetching: false })).toBeNull();
    expect(saveBlock(st({ name: 'أ', phone: '0114' }), { debounced: '', fetching: false })).toBeNull();   // short number: no search to wait for
    expect(saveBlock(wizardFor(cust), { debounced: '', fetching: false })).toBeNull();                      // linked customer: nothing to wait for
  });
});

describe('payload', () => {
  it('new customer, everything empty: only the name, nulls, in_repair, mobile, no paidNow', () => {
    const p = toPayload(st({ name: '  أحمد  ' }), null);
    expect(p).toEqual({ customer: { name: 'أحمد' }, deviceType: 'موبايل', deviceModel: null, problem: null, status: 'in_repair', notes: null });
    expect('paidNow' in p).toBe(false);
  });
  it('new customer with a phone typed in Arabic digits: digits are cleaned', () => {
    expect(toPayload(st({ name: 'أ', phone: '٠١٠١٢٣٤٥٦٧٨' }), null).customer).toEqual({ name: 'أ', phone: '01012345678' });
    expect(toPayload(st({ name: 'أ', phone: '   ' }), null).customer).toEqual({ name: 'أ' });
  });
  it('registered customer: linked by id (name and phone not sent)', () => {
    expect(toPayload(st({ name: 'محمد عبدالله', phone: '01145194588' }), 7).customer).toEqual({ id: 7 });
  });
  it('model, problem and notes are trimmed; the deposit is sent as paidNow only when above zero', () => {
    const base = st({ name: 'أ', model: ' A12 ', problem: 'شاشة + بطارية', notes: ' ملاحظة ' });
    expect(toPayload({ ...base, deposit: 10000 }, null)).toMatchObject({ deviceModel: 'A12', problem: 'شاشة + بطارية', notes: 'ملاحظة', paidNow: 10000 });
    expect('paidNow' in toPayload({ ...base, deposit: 0 }, null)).toBe(false);
    expect('paidNow' in toPayload({ ...base, deposit: null }, null)).toBe(false);
    expect(depositOf({ deposit: 0 })).toBeNull(); expect(depositOf({ deposit: 50 })).toBe(50);
  });
  it('never sends a price', () => {
    const p = toPayload(st({ name: 'أ', deposit: 5000 }), null) as unknown as Record<string, unknown>;
    for (const k of ['laborCost', 'discount', 'parts']) expect(k in p).toBe(false);
  });
});

describe('review table', () => {
  it('shows customer, phone, device, problem, deposit, with « — » for the empty ones', () => {
    expect(reviewRows(st({ name: 'أحمد' })).map((r) => [r.label, r.value])).toEqual([['العميل', 'أحمد'], ['الهاتف', '—'], ['الجهاز', '—'], ['العطل', '—'], ['العربون', '—']]);
    const r = reviewRows(st({ name: 'أحمد', phone: '٠١٠١٢٣٤٥٦٧٨', model: 'A12', problem: 'شاشة', deposit: 15050 }));
    expect(r.map((x) => x.value)).toEqual(['أحمد', '01012345678', 'A12', 'شاشة', '150.50 ج.م']);
  });
});

describe('receive mode (wizard default, classic stays selectable)', () => {
  const store = new Map<string, string>();
  const g = globalThis as { localStorage?: unknown };
  afterEach(() => { delete g.localStorage; store.clear(); });
  it('defaults to the wizard; remembers the classic choice; survives a broken storage', () => {
    expect(getReceiveMode()).toBe('wizard');                                   // no storage at all (node): never throws
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(getReceiveMode()).toBe('wizard');
    setReceiveMode('classic'); expect(getReceiveMode()).toBe('classic');
    setReceiveMode('wizard'); expect(getReceiveMode()).toBe('wizard');
    store.set('fixmanager.receiveMode', 'garbage'); expect(getReceiveMode()).toBe('wizard');
    g.localStorage = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(getReceiveMode()).toBe('wizard'); expect(() => setReceiveMode('classic')).not.toThrow();
  });
});
