import { describe, expect, it } from 'vitest';
import { changed, COLUMN_LABEL, columnLabel, lastRunLine, recentLine, RECENT_DIRECTION, rejectedLine, subject, shownValue } from '../src/modules/settings/lib/syncLabels';

const conflict = (over: object = {}) => ({ id: 1, tbl: 'customers', remoteId: 3, localId: 1, reason: 'changed-here' as const, at: '2026-12-14T09:00:00.000Z', fields: [], label: 'محمد', detail: null, peer: null, ...over });

describe('what the last exchange did', () => {
  const last = { at: '2026-12-17T11:20:00.000Z', sent: 7, received: 2, updated: 1, questions: 0, pending: 0 };
  it('says what left and what arrived when it worked, so «أعرف إزاي إنه رفع» has an answer', () => {
    const line = lastRunLine({ last, problem: null });
    expect(line?.tone).toBe('muted');
    expect(line?.text).toContain('اتبعت 7 للموبايل');
    expect(line?.text).toContain('وصل 2 من الموبايل');
  });
  it('still says why when it did not, and that it is retrying', () => {
    const line = lastRunLine({ last: null, problem: { at: last.at, kind: 'error', message: 'النت قطع. اللي عملته محفوظ.' } });
    expect(line?.tone).toBe('warning');
    expect(line?.text).toContain('النت قطع');
    expect(line?.text).toContain('بنجرب تاني لوحدنا');
  });
  it('keeps the last time sync really worked, so a failure is not a dead end', () => {
    const line = lastRunLine({ last, problem: { at: '2026-12-17T11:25:00.000Z', kind: 'error', message: 'النت قطع.' } });
    expect(line?.text).toContain('بنجرب تاني لوحدنا');
    expect(line?.text).toContain('آخر مرة نجحت');
  });
  it('drops a failure that a later exchange already beat, so a stale warning never sits on a working queue', () => {
    const line = lastRunLine({ last, problem: { at: '2026-12-17T11:10:00.000Z', kind: 'error', message: 'النت قطع.' } });
    expect(line?.tone).toBe('muted');
    expect(line?.text).toContain('اتبعت 7 للموبايل');
  });
  it('says nothing before the first exchange', () => {
    expect(lastRunLine({ last: null, problem: null })).toBeNull();
    expect(lastRunLine(undefined)).toBeNull();
  });
  it('names the direction as a finished move, so it cannot be read backwards', () => {
    expect(RECENT_DIRECTION.in).toBe('وصل من الموبايل');
    expect(RECENT_DIRECTION.out).toBe('راح للموبايل');
  });
});

describe('the sync card wording', () => {
  it('counts in his words, not «1 حاجات»', () => {
    expect(changed(1)).toBe('فيه حاجة واحدة اتغيرت على الجهازين');
    expect(changed(2)).toBe('فيه حاجتين اتغيروا على الجهازين');
    expect(changed(5)).toBe('فيه 5 حاجات اتغيروا على الجهازين');
  });

  it('names the row and the table the way he knows them', () => {
    expect(subject(conflict())).toBe('عميل: محمد');
    expect(subject(conflict({ tbl: 'repairs', label: 'DV-0001' }))).toBe('جهاز في الإصلاح: DV-0001');
    expect(subject(conflict({ label: '' }))).toBe('عميل');
    expect(subject(conflict({ tbl: 'unknown_table', label: '' }))).toBe('بيانات');
  });

  it('says in his words why a row could not be applied', () => {
    const refused = conflict({ reason: 'rejected', tbl: 'items', label: 'صنف الموبايل', peer: 'phone', detail: 'صنف «صنف الموبايل» جاي من الموبايل ومقدرتش يتطبق: فيه صنف تاني بنفس الكود' });
    expect(rejectedLine(refused)).toBe('صنف «صنف الموبايل» جاي من الموبايل ومقدرتش يتطبق: فيه صنف تاني بنفس الكود');
    expect(rejectedLine(conflict())).toBe('عميل: محمد');
  });

  it('shows money as money, a status as its label, and nothing as «فاضي»', () => {
    expect(shownValue('amount', 20000)).toMatch(/200/);
    expect(shownValue('notes', 'من الموبايل')).toBe('من الموبايل');
    expect(shownValue('notes', null)).toBe('فاضي');
    expect(shownValue('notes', '')).toBe('فاضي');
    expect(shownValue('status', 'in_repair')).not.toBe('in_repair');
  });

  it('says nothing about the exchange before one has run', () => {
    expect(lastRunLine(undefined)).toBeNull();
    expect(lastRunLine({ last: null, problem: null })).toBeNull();
  });

  it('says there was nothing new when the exchange moved nothing', () => {
    const line = lastRunLine({ last: { at: '2026-12-15T18:00:00.000Z', sent: 0, received: 0, updated: 0, questions: 0, pending: 0 }, problem: null });
    expect(line?.tone).toBe('muted');
    expect(line?.text).toContain('اتبعت 0 للموبايل');
    expect(line?.text).toContain('وصل 0 من الموبايل');
  });

  it('counts what left and what arrived', () => {
    const line = lastRunLine({ last: { at: '2026-12-15T18:00:00.000Z', sent: 3, received: 1, updated: 2, questions: 0, pending: 0 }, problem: null });
    expect(line?.text).toContain('اتبعت 3 للموبايل');
    expect(line?.text).toContain('وصل 1 من الموبايل');
  });

  it('says it as a warning when the start was skipped or the exchange failed', () => {
    expect(lastRunLine({ last: null, problem: { at: '2026-12-15T18:00:00.000Z', kind: 'skipped', message: 'المزامنة ماتعملتش: حساب Google مش مقروء.' } }))
      .toEqual({ tone: 'warning', text: 'آخر مزامنة ما كملتش: المزامنة ماتعملتش: حساب Google مش مقروء.' });
    expect(lastRunLine({ last: { at: '2026-12-15T18:00:00.000Z', sent: 5, received: 0, updated: 0, questions: 0, pending: 5 }, problem: { at: '2026-12-15T18:05:00.000Z', kind: 'error', message: 'تعذّر الاتصال بـ Google Drive' } }))
      .toEqual({ tone: 'warning', text: 'تعذّر الاتصال بـ Google Drive بنجرب تاني لوحدنا. آخر مرة نجحت: 15‏/12‏/2026، 8:00 م' });
  });

  it('never puts a column name or a stored timestamp in front of him', () => {
    expect(columnLabel('notes')).toBe('ملاحظات');
    expect(columnLabel('some_internal_column')).toBe('قيمة');
    expect(columnLabel('deleted_at')).not.toBe('deleted_at');
    expect(shownValue('deleted_at', '2026-12-15T19:17:00.210Z')).toBe('اتشال');
    expect(shownValue('deleted_at', null)).toBe('موجود');
    expect(shownValue('received_at', '2026-12-15T19:17:00.210Z')).not.toContain('T19:17');
    expect(shownValue('is_quick', true)).toBe('آه');
  });

  it('names a change that moved between the devices, and which way it went', () => {
    expect(recentLine({ key: 'k', tbl: 'repairs', label: 'DV-0001', op: 'update', at: '2026-12-15T19:00:00.000Z', direction: 'out' })).toBe('جهاز في الإصلاح: DV-0001');
    expect(recentLine({ key: 'k', tbl: 'customers', label: 'محمد', op: 'insert', at: '2026-12-15T19:00:00.000Z', direction: 'in' })).toBe('عميل: محمد');
    expect(recentLine({ key: 'k', tbl: 'customers', label: '', op: 'insert', at: '2026-12-15T19:00:00.000Z', direction: 'in' })).toBe('عميل');
    expect(recentLine({ key: 'k', tbl: 'unknown_table', label: '', op: 'update', at: '2026-12-15T19:00:00.000Z', direction: 'in' })).toBe('بيانات');
    expect(RECENT_DIRECTION.in).toBe('وصل من الموبايل');
    expect(RECENT_DIRECTION.out).toBe('راح للموبايل');
  });

  it('labels the columns he will read', () => {
    expect(COLUMN_LABEL.amount).toBe('المبلغ');
    expect(COLUMN_LABEL.notes).toBe('ملاحظات');
  });
});

import { bootstrapLine, pairingExpiryLine, reviewLine, reviewValue } from '../src/modules/settings/lib/syncLabels';
import type { BootstrapStatus, SyncReviewEntry } from '../src/api/sync';

const boot = (over: Partial<BootstrapStatus> = {}): BootstrapStatus => ({
  state: 'verified', generation: 1, detail: null, chunksDone: 0, chunksTotal: 0,
  pairingCode: null, pairingExpiresAt: null, recoveryCodeOnce: null, ...over,
});

describe('linking a phone, in his words', () => {
  it('names every state plainly and never shows a machine detail word', () => {
    for (const state of ['unpaired', 'pairing', 'bootstrapping', 'verifying', 'verified', 'verify-failed', 'fenced'] as const) {
      const line = bootstrapLine(boot({ state, detail: 'not-authorised' }));
      expect(line?.title).toBeTruthy();
      expect(`${line?.title} ${line?.text}`).not.toContain('not-authorised');
    }
    expect(bootstrapLine(boot({ state: 'unpaired' }))?.title).toContain('مش مربوط');
    expect(bootstrapLine(boot({ state: 'fenced' }))?.text).toContain('كود الاسترجاع');
    expect(bootstrapLine(null)).toBeNull();
    expect(bootstrapLine(undefined)).toBeNull();
  });
  it('says the phone cannot edit until the transfer is verified', () => {
    expect(bootstrapLine(boot({ state: 'pairing' }))?.text).toContain('مش هيقدر يعدّل');
    expect(bootstrapLine(boot({ state: 'verifying' }))?.text).toContain('مش هيقدر يعدّل');
  });
  it('uses the part count the backend gives, and invents none when it gives none', () => {
    expect(bootstrapLine(boot({ state: 'bootstrapping', chunksTotal: 3 }))?.text).toContain('3 أجزاء');
    expect(bootstrapLine(boot({ state: 'bootstrapping', chunksTotal: 0 }))?.text).not.toMatch(/\d/);
  });
  it('explains an expired or locked pairing code instead of claiming all is well', () => {
    expect(bootstrapLine(boot({ detail: 'pairing-expired' }))?.tone).toBe('warn');
    expect(bootstrapLine(boot({ detail: 'pairing-attempts' }))?.tone).toBe('warn');
    expect(bootstrapLine(boot())?.tone).toBe('ok');
  });
  it('counts the pairing code down and says when it has ended', () => {
    const now = new Date('2026-12-17T18:00:00.000Z');
    expect(pairingExpiryLine('2026-12-17T18:07:00.000Z', now)).toContain('فاضل 7 دقايق');
    expect(pairingExpiryLine('2026-12-17T18:01:00.000Z', now)).toContain('دقيقة واحدة');
    expect(pairingExpiryLine('2026-12-17T17:59:00.000Z', now)).toContain('خلص وقته');
    expect(pairingExpiryLine(null, now)).toBeNull();
    expect(pairingExpiryLine('not-a-date', now)).toBeNull();
  });
});

describe('the review log, in his words', () => {
  const entry = (over: Partial<SyncReviewEntry> = {}): SyncReviewEntry => ({
    id: 1, at: '2026-12-17T18:00:00.000Z', tbl: 'customers', uid: 'u1', localId: 1, column: 'phone',
    reason: 'same-field', kept: '01000000000', lost: '01111111111', keptAuthor: 'android', lostAuthor: 'pc', ...over,
  });
  it('says what stayed, what did not, and which device each came from', () => {
    const r = reviewLine(entry());
    expect(r.title).toBe('عميل — التليفون');
    expect(r.kept).toContain('اللي فضل (من الموبايل): 01000000000');
    expect(r.lost).toContain('اللي ما اتطبقش (من الكومبيوتر): 01111111111');
    expect(r.why).toContain('اللي وصل الأول');
  });
  it('never shows an internal author id or a raw reason word', () => {
    const r = reviewLine(entry({ reason: 'some-new-reason', keptAuthor: 'uid-abc-123', lostAuthor: null }));
    expect(`${r.why} ${r.kept} ${r.lost}`).not.toContain('uid-abc-123');
    expect(r.why).not.toContain('some-new-reason');
  });
  it('reads a deleted row and several fields at once, with money as money', () => {
    expect(reviewValue(null, '(deleted)')).toBe('اتشال');
    expect(reviewValue(null, null)).toBe('فاضي');
    expect(reviewValue(null, JSON.stringify({ name: 'محمد', amount: 20000 }))).toContain('الاسم: محمد');
    expect(reviewValue(null, JSON.stringify({ amount: 20000 }))).toMatch(/200/);
    expect(reviewValue('amount', '20000')).toMatch(/200/);
    expect(reviewValue('notes', '{مش json')).toBe('{مش json');
  });
});
