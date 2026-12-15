import type { RepairStatus } from '../../../../shared/types/enums';
import type { Piastres } from '../../core/utils/money';
import type { ApiWarning, RepairItem } from '../../../../shared/types/repairs';

// API contract types live in shared/types/repairs.ts (also used by the frontend); re-exported here for the module.
export type {
  Repair, RepairWithFinancials, RepairItem, RepairPayment, RepairStatusHistoryRow, RepairStats, CustomerBrief,
  RepairListRow, RepairItemLine, RepairDetails, RepairSummary, RemoveRepairResult, MergeDuplicateResult,
} from '../../../../shared/types/repairs';
export type { ApiWarning as Warning } from '../../../../shared/types/repairs';
export interface Result<T> { data: T; warnings: ApiWarning[] }

export interface NewRepair {
  customerId: number; deviceType?: string; deviceModel?: string | null; problem?: string | null;
  partsTotal: Piastres; laborCost: Piastres; discount: Piastres; notes?: string | null; receivedAt?: string; isQuick?: boolean;
}
export interface RepairAmountsPatch { partsTotal: Piastres; laborCost: Piastres; discount: Piastres }
export interface RepairListParams {
  status?: RepairStatus; customerId?: number;
  /** Extra customers whose repairs match the free-text query (resolved by the parties service; devices never joins customers). */
  customerIds?: number[];
  /** When the query is just a number ("25", "dv25", "٢٥"): the device code it means ("DV-0025"). That row is listed first. */
  exactCode?: string;
  q?: string; owingOnly?: boolean; quickOnly?: boolean; receivedFrom?: string; receivedTo?: string; limit?: number; offset?: number;
}

export type NewRepairItem = Omit<RepairItem, 'id' | 'createdAt' | 'itemBrand'>;

/** What the ledger SHOULD contain for a repair (rule 1). Service compares with treasury's existing sums. */
export interface RepairLedgerTarget { repairId: number; paidTotal: Piastres; partsCost: Piastres; targetCapital: Piastres; targetProfit: Piastres }

export interface CustomerOutstanding { customerId: number; outstanding: Piastres; repairsCount: number }

