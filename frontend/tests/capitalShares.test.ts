import { describe, expect, it } from 'vitest';
import { capitalOverview, capitalShares } from '../src/modules/treasury/lib/capitalOverview';

describe('capitalShares', () => {
  it('splits cash and goods into whole percents that add to 100', () => {
    expect(capitalShares(capitalOverview(100_00, 300_00, 0))).toEqual({ cash: 25, goods: 75 });
    expect(capitalShares(capitalOverview(1_00, 2_00, 0))).toEqual({ cash: 33, goods: 67 });
  });
  it('handles an empty drawer, empty shelves and a negative drawer', () => {
    expect(capitalShares(capitalOverview(0, 33_963_00, 0))).toEqual({ cash: 0, goods: 100 });
    expect(capitalShares(capitalOverview(0, 0, 0))).toEqual({ cash: 0, goods: 0 });
    expect(capitalShares(capitalOverview(-50_00, 100_00, 0))).toEqual({ cash: 0, goods: 100 });
  });
});

import { capitalGap } from '../src/modules/treasury/lib/capitalOverview';

describe('capitalGap', () => {
  it('holding less than the fixed capital is a deficit (the 20,000 / 19,000 goods / 500 drawer case)', () => {
    expect(capitalGap(20_000_00, 500_00, 19_000_00)).toEqual({ state: 'short', held: 19_500_00, amount: 500_00 });
  });
  it('covering the deficit by a deposit, or lowering the capital to what exists, both balance it', () => {
    expect(capitalGap(20_000_00, 1_000_00, 19_000_00).state).toBe('balanced');
    expect(capitalGap(19_500_00, 500_00, 19_000_00).state).toBe('balanced');
  });
  it('more than the capital is a surplus; no capital set yet is its own state', () => {
    expect(capitalGap(20_000_00, 1_500_00, 19_000_00)).toEqual({ state: 'over', held: 20_500_00, amount: 500_00 });
    expect(capitalGap(null, 500_00, 19_000_00)).toEqual({ state: 'unset', held: 19_500_00 });
  });
});
