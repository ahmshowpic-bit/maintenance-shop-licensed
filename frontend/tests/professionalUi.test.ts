import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('professional settings UI', () => {
  it('has no compare, recent-changes, review-log or waiting explanation', () => {
    const card = read('../src/modules/settings/components/SyncCard.tsx');
    for (const gone of ['مقارنة الجهازين', 'أحدث التغييرات', 'سجل القيم', 'النقل في الانتظار', 'syncApi.compare', 'syncApi.recent']) {
      expect(card).not.toContain(gone);
    }
    expect(card).toContain('المزامنة مع الهاتف');
  });
  it('keeps essential actions and decisions', () => {
    const card = read('../src/modules/settings/components/SyncCard.tsx');
    expect(card).toContain('DuplicateNotice');
    expect(card).toContain('لاحقًا');
  });
});

describe('single startup loading bar', () => {
  it('keeps one splash until data is ready and no page-loader bar', () => {
    const layout = read('../src/layouts/AppLayout.tsx');
    expect(layout).toContain('StartupSplash');
    expect(layout).not.toContain('2500');
    if (existsSync(new URL('../src/components/PageLoader.tsx', import.meta.url))) expect(read('../src/components/PageLoader.tsx')).not.toContain('LoadingBar');
  });
});

describe('full-screen notifications', () => {
  it('has no white dialog frame or duplicate subtitle', () => {
    const layout = read('../src/layouts/AppLayout.tsx');
    expect(layout).toContain('SmartAlertsPanel full');
    expect(layout).not.toContain('تنبيهات العمل داخل التطبيق');
  });
});
