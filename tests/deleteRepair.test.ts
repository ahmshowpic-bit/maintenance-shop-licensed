import { describe, expect, it } from 'vitest';
import { skippedWarning } from '../src/modules/devices/components/DeleteRepairDialog';

describe('skippedWarning', () => {
  it('says nothing when everything that can be undone is being undone', () => {
    expect(skippedWarning(true, true, true, true)).toBeNull();
    expect(skippedWarning(false, false, false, false)).toBeNull();      // no parts, no money: nothing applies
    expect(skippedWarning(true, true, false, false)).toBeNull();        // no money to reverse is not a warning
  });
  it('speaks only about choices that exist', () => {
    expect(skippedWarning(false, false, true, false)).toContain('الأموال');
    expect(skippedWarning(false, false, true, false)).not.toContain('القطع');
    expect(skippedWarning(true, false, false, false)).toContain('القطع');
    expect(skippedWarning(true, false, false, false)).not.toContain('الأموال');
  });
  it('warns about both when both are skipped', () => {
    expect(skippedWarning(true, false, true, false)).toContain('الخيارين');
  });
});
