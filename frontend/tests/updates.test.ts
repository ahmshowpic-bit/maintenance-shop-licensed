import { describe, expect, it } from 'vitest';
import { parseNotes } from '../src/modules/updates/lib/updates';

describe('parseNotes', () => {
  it('turns release text into plain bullet lines', () => {
    const body = '## الجديد\n- شارة الشهر على الكارد\n* **إصلاح** الاسكرول\n\n1. أيقونة الدرج\nسطر عادي';
    expect(parseNotes(body)).toEqual(['شارة الشهر على الكارد', 'إصلاح الاسكرول', 'أيقونة الدرج', 'سطر عادي']);
  });
  it('caps the list and handles empty text', () => {
    expect(parseNotes(Array.from({ length: 30 }, (_, i) => `- ${i}`).join('\n'))).toHaveLength(12);
    expect(parseNotes('')).toEqual([]);
  });
});
