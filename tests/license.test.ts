import { describe, expect, it } from 'vitest';
import type { LicenseStatus } from '../../shared/types/license';
import { licenseNotice } from '../src/modules/license/lib/licenseNotice';

const base: LicenseStatus = { state: 'active', message: '', deviceId: 'AAAA-BBBB-CCCC-DDDD-EEEE', hardwareId: null, plan: 'term', features: ['sync', 'reports', 'shortages', 'inventory', 'customers', 'suppliers', 'repairs', 'treasury', 'backup', 'whatsapp', 'export'], owner: 'محل الأمل', expiresAt: '2027-10-14', daysLeft: 200, activations: 1 };

describe('license banner', () => {
  it('says nothing while there is plenty of time', () => {
    expect(licenseNotice(undefined)).toBeNull();
    expect(licenseNotice(base)).toBeNull();
    expect(licenseNotice({ ...base, daysLeft: 15 })).toBeNull();
  });
  it('warns during the last 14 days', () => {
    expect(licenseNotice({ ...base, daysLeft: 14 })).toMatchObject({ level: 'warning' });
    expect(licenseNotice({ ...base, daysLeft: 5 })?.text).toContain('5 يوم');
    expect(licenseNotice({ ...base, daysLeft: 1 })?.text).toContain('غدًا');
  });
  it('turns red when expired or when the PC date is wrong', () => {
    expect(licenseNotice({ ...base, state: 'expired', daysLeft: 0 })).toMatchObject({ level: 'danger' });
    expect(licenseNotice({ ...base, state: 'clock' })?.text).toContain('تاريخ الجهاز');
  });
});
