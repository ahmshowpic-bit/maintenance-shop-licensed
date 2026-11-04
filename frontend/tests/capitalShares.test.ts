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
