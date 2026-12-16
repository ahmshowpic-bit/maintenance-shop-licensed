import { describe, expect, it } from 'vitest';
import { changed, COLUMN_LABEL, columnLabel, lastRunLine, recentLine, RECENT_DIRECTION, rejectedLine, subject, shownValue } from '../src/modules/settings/lib/syncLabels';

const conflict = (over: object = {}) => ({ id: 1, tbl: 'customers', remoteId: 3, localId: 1, reason: 'changed-here' as const, at: '2026-12-14T09:00:00.000Z', fields: [], label: 'محمد', detail: null, peer: null, ...over });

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
    expect(lastRunLine({ last: { at: '2026-12-15T18:00:00.000Z', sent: 0, received: 0, updated: 0, questions: 0, pending: 0 }, problem: null }))
      .toEqual({ tone: 'muted', text: 'آخر مرة فتحت البرنامج: مفيش جديد على الجهازين' });
  });

  it('counts what moved, and counts an updated row as one that arrived', () => {
    expect(lastRunLine({ last: { at: '2026-12-15T18:00:00.000Z', sent: 3, received: 1, updated: 2, questions: 0, pending: 0 }, problem: null }))
      .toEqual({ tone: 'muted', text: 'آخر مرة فتحت البرنامج: اترفع للطابور 3 تغيير، ووصل 3' });
  });

  it('says it as a warning when the start was skipped or the exchange failed', () => {
    expect(lastRunLine({ last: null, problem: { at: '2026-12-15T18:00:00.000Z', kind: 'skipped', message: 'المزامنة ماتعملتش: حساب Google مش مقروء.' } }))
      .toEqual({ tone: 'warning', text: 'آخر مرة فتحت البرنامج: المزامنة ماتعملتش: حساب Google مش مقروء.' });
    expect(lastRunLine({ last: { at: '2026-12-15T18:00:00.000Z', sent: 5, received: 0, updated: 0, questions: 0, pending: 5 }, problem: { at: '2026-12-15T18:05:00.000Z', kind: 'error', message: 'تعذّر الاتصال بـ Google Drive' } }))
      .toEqual({ tone: 'warning', text: 'آخر مرة فتحت البرنامج: تعذّر الاتصال بـ Google Drive' });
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
    expect(RECENT_DIRECTION.in).toBe('من الموبايل');
    expect(RECENT_DIRECTION.out).toBe('للموبايل');
  });

  it('labels the columns he will read', () => {
    expect(COLUMN_LABEL.amount).toBe('المبلغ');
    expect(COLUMN_LABEL.notes).toBe('ملاحظات');
  });
});
