import { describe, expect, it } from 'vitest';
import { readyMessage, reminderMessage, waLink, waNumber } from '../src/lib/whatsapp';

describe('waNumber', () => {
  it('turns Egyptian mobiles into the international form, whatever way they were typed', () => {
    for (const p of ['01145194588', '+20 114 519 4588', '00201145194588', '201145194588', '1145194588', '٠١١٤٥١٩٤٥٨٨', '0114-519-4588'])
      expect(waNumber(p)).toBe('201145194588');
  });
  it('refuses what cannot be a WhatsApp number (so the button is never aimed at the wrong person)', () => {
    for (const p of [null, undefined, '', '—', '123', '0114519', '02 2345 6789 0000 0000', 'abc'])
      expect(waNumber(p)).toBeNull();
  });
});

describe('readyMessage / waLink', () => {
  const base = { name: 'أحمد سيد', device: 'OPPO A15', total: 20000, remaining: 20000, shopName: 'المتخصص', shopPhone: '01000000000' };
  it('asks for the balance when something is owed', () => {
    const m = readyMessage(base);
    expect(m).toContain('أحمد سيد'); expect(m).toContain('OPPO A15'); expect(m).toContain('المطلوب: 200 ج.م'); expect(m).toContain('01000000000'); expect(m).toContain('المتخصص');
  });
  it('says settled when fully paid, and says nothing about money when nothing was charged', () => {
    expect(readyMessage({ ...base, remaining: 0 })).toContain('الحساب مسدّد بالكامل');
    const free = readyMessage({ ...base, total: 0, remaining: 0 });
    expect(free).not.toContain('المطلوب'); expect(free).not.toContain('مسدّد');
  });
  it('copes with a missing model and missing shop details', () => {
    const m = readyMessage({ ...base, device: null, shopName: '', shopPhone: '' });
    expect(m).toContain('جهازك جاهز للاستلام'); expect(m).not.toContain('للاستفسار'); expect(m.endsWith('شكراً لثقتك')).toBe(true);
  });
  it('builds a WhatsApp Web link aimed at the stored number, or none', () => {
    const l = waLink('01145194588', 'مرحبا');
    expect(l).toBe(`https://web.whatsapp.com/send?phone=201145194588&text=${encodeURIComponent('مرحبا')}`);
    expect(waLink('—', 'x')).toBeNull();
  });
});

describe('reminderMessage', () => {
  const base = { name: 'عمرو', remaining: 50000, repairsCount: 1, shopName: 'المتخصص', shopPhone: '01000000000' };
  it('is friendly and states what is owed for one repair', () => {
    const m = reminderMessage(base);
    expect(m).toContain('عمرو'); expect(m).toContain('مبلغ متبقي 500 ج.م'); expect(m).toContain('01000000000'); expect(m).toContain('المتخصص');
    expect(m).not.toContain('عمليات');
  });
  it('states the total and the number of repairs when there are several', () => {
    const m = reminderMessage({ ...base, remaining: 125050, repairsCount: 3 });
    expect(m).toContain('إجمالي المتبقي'); expect(m).toContain('1,250.50 ج.م'); expect(m).toContain('3 عمليات');
  });
  it('copes with missing shop details', () => {
    const m = reminderMessage({ ...base, shopName: '', shopPhone: '' });
    expect(m).not.toContain('للاستفسار'); expect(m.endsWith('شكراً لثقتك')).toBe(true);
  });
});
