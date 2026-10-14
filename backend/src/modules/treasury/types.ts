import type { CapitalKind, ProfitKind } from '../../../../shared/types/enums';
import type { Piastres } from '../../core/utils/money';

export type CapitalRefType = 'repair' | 'supplier_payment' | 'stock_movement' | 'profit_transaction';
export type ProfitRefType = 'repair' | 'capital_transaction';

export interface LedgerRow<K extends string, R extends string> {
  id: number; amount: Piastres; kind: K; note: string | null; refType: R | null; refId: number | null; createdAt: string;
}
export type CapitalTransaction = LedgerRow<CapitalKind, CapitalRefType>;
export type ProfitTransaction = LedgerRow<ProfitKind, ProfitRefType>;
export interface NewLedgerEntry<K extends string, R extends string> {
  amount: Piastres; kind: K; note?: string | null; refType?: R | null; refId?: number | null; createdAt?: string;
}
export interface LedgerListParams { kind?: string; from?: string; to?: string; limit?: number; offset?: number }
