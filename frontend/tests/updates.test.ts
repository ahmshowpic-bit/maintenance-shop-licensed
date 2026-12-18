import { describe, expect, it } from 'vitest';
import { parseNotes } from '../src/modules/updates/lib/updates';

describe('customer update notes', () => {
  it('keeps concise Arabic customer benefits only', () => {
    const body = '## الجديد\n- واجهة أبسط وأوضح.\n- sync2 trial debug\n- مزامنة أسرع وأكثر استقرارًا.';
    expect(parseNotes(body)).toEqual(['واجهة أبسط وأوضح.', 'مزامنة أسرع وأكثر استقرارًا.']);
  });
  it('caps the list and handles empty text', () => {
    expect(parseNotes(Array.from({ length: 30 }, (_, i) => `- تحسين ${i}`).join('\n'))).toHaveLength(5);
    expect(parseNotes('')).toEqual([]);
  });
});
