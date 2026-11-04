import type {
  AdjustBalanceBody, CapitalEntry, CapitalTargetBody, LedgerQuery, MoneyBody, ProfitEntry, TreasuryResult, TreasurySummary,
} from '@shared/types/treasury';
import { request } from './client';

export type LedgerSide = 'capital' | 'profit';
const base = (side: LedgerSide) => (side === 'capital' ? '/treasury/capital' : '/treasury/profits');

export const treasuryApi = {
  summary: async () => (await request<TreasurySummary>({ method: 'GET', url: '/treasury/summary' })).data,
  async ledger(side: LedgerSide, q: LedgerQuery) {
    const r = await request<Array<CapitalEntry | ProfitEntry>>({ method: 'GET', url: `${base(side)}/transactions`, params: q });
    return { rows: r.data, total: r.meta.total ?? 0 };
  },
  deposit: async (b: MoneyBody) => (await request<TreasuryResult>({ method: 'POST', url: '/treasury/capital/deposit', data: b })).data,
  withdrawCapital: async (b: MoneyBody) => (await request<TreasuryResult>({ method: 'POST', url: '/treasury/capital/withdraw', data: b })).data,
  adjustCapital: async (b: AdjustBalanceBody) => (await request<TreasuryResult>({ method: 'POST', url: '/treasury/capital/adjust', data: b })).data,
  setCapitalTarget: async (b: CapitalTargetBody) => (await request<{ target: number | null }>({ method: 'PUT', url: '/treasury/capital/target', data: b })).data,
  withdrawProfit: async (b: MoneyBody) => (await request<TreasuryResult>({ method: 'POST', url: '/treasury/profits/withdraw', data: b })).data,
  transferProfit: async (b: MoneyBody) => (await request<TreasuryResult>({ method: 'POST', url: '/treasury/profits/transfer', data: b })).data,
  adjustProfit: async (b: AdjustBalanceBody) => (await request<TreasuryResult>({ method: 'POST', url: '/treasury/profits/adjust', data: b })).data,
};
