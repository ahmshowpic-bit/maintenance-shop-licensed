import { describe, expect, it } from 'vitest';
import { changed, COLUMN_LABEL, subject, shownValue } from '../src/modules/settings/lib/syncLabels';

const conflict = (over: object = {}) => ({ id: 1, tbl: 'customers', remoteId: 3, localId: 1, reason: 'changed-here' as const, at: '2026-12-14T09:00:00.000Z', fields: [], label: 'محمد', ...over });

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

  it('shows money as money, a status as its label, and nothing as «فاضي»', () => {
    expect(shownValue('amount', 20000)).toMatch(/200/);
    expect(shownValue('notes', 'من الموبايل')).toBe('من الموبايل');
    expect(shownValue('notes', null)).toBe('فاضي');
    expect(shownValue('notes', '')).toBe('فاضي');
    expect(shownValue('status', 'in_repair')).not.toBe('in_repair');
  });

  it('labels the columns he will read', () => {
    expect(COLUMN_LABEL.amount).toBe('المبلغ');
    expect(COLUMN_LABEL.notes).toBe('ملاحظات');
  });
});
