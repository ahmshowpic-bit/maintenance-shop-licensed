import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api/client';
import { drawerShortOf, fundField, setFundingPresenter, withDrawerFunding } from '../src/modules/treasury/lib/drawerFunding';
import { capitalOverview } from '../src/modules/treasury/lib/capitalOverview';

const short = (over: object = {}) => new ApiError('INSUFFICIENT_BALANCE', 'الدرج ناقص', 409, { reason: 'drawer_short', shortfall: 20000, drawer: 5000, profit: 30000, ...over });

describe('drawer shortfall', () => {
  it('recognises only the drawer-short error', () => {
    expect(drawerShortOf(short())).toEqual({ reason: 'drawer_short', shortfall: 20000, drawer: 5000, profit: 30000 });
    expect(drawerShortOf(new ApiError('INSUFFICIENT_BALANCE', 'رصيد الأرباح', 409))).toBeNull();
    expect(drawerShortOf(new ApiError('VALIDATION_ERROR', 'x', 422, { reason: 'drawer_short', shortfall: 1 }))).toBeNull();
    expect(drawerShortOf(new Error('x'))).toBeNull();
  });

  it('asks once, then repeats the SAME request with the chosen source (and only that one request)', async () => {
    const seen: Array<{ n: number; fund: string | undefined }> = [];
    let calls = 0;
    const spend = withDrawerFunding(async (v: number) => {
      calls += 1;
      const body = { v, ...fundField() };                 // what the API function does when it builds the body
      seen.push({ n: calls, fund: body.fundFrom });
      if (!body.fundFrom) throw short();
      return `ok-${v}`;
    });
    let asked = 0;
    setFundingPresenter(async (d) => { asked += 1; expect(d.shortfall).toBe(20000); return 'external'; });
    expect(await spend(7)).toBe('ok-7');
    expect(asked).toBe(1);
    expect(seen).toEqual([{ n: 1, fund: undefined }, { n: 2, fund: 'external' }]);
    expect(fundField()).toEqual({});                      // consumed: the next, unrelated request is not funded
    setFundingPresenter(null);
  });

  it('cancel (or no dialog) keeps the original error; other errors pass untouched', async () => {
    const failing = withDrawerFunding(async () => { throw short(); });
    setFundingPresenter(async () => null);
    let err: unknown;
    try { await failing(1); } catch (e) { err = e; }
    expect(drawerShortOf(err)).toBeTruthy();
    setFundingPresenter(null);
    err = undefined;
    try { await failing(1); } catch (e) { err = e; }
    expect(drawerShortOf(err)).toBeTruthy();
    setFundingPresenter(async () => 'profit');
    const other = withDrawerFunding(async () => { throw new ApiError('NOT_FOUND', 'x', 404); });
    err = undefined;
    try { await other(1); } catch (e) { err = e; }
    expect((err as ApiError).code).toBe('NOT_FOUND');
    setFundingPresenter(null);
  });
});

describe('capital overview', () => {
  it('drawer + stock = total; minus supplier debt = net (profits are not part of it)', () => {
    expect(capitalOverview(292_500, 3_581_500, 1_831_500)).toEqual({ drawer: 292_500, stock: 3_581_500, total: 3_874_000, supplierDebt: 1_831_500, net: 2_042_500 });
  });
});
