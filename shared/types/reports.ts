import type { IsoDateTime, Piastres } from './common';
import type { RepairStatus } from './enums';

export interface StockAlertRow { itemId: number; name: string; brand?: string | null; quantity: number; minQuantity: number; stockStatus: 'out' | 'low' }
export interface DebtorRow { customerId: number; name: string; outstanding: Piastres; repairsCount: number }
export interface SupplierDebtRow { supplierId: number; name: string; outstanding: Piastres }

/** The home screen. "Today" and "this month" are Africa/Cairo calendar periods; money in piastres. */
export interface DashboardData {
  generatedAt: IsoDateTime;
  /** The Cairo month the month-scoped figures describe ("2026-10"); `isCurrent` = it is the month we are in. */
  month: { key: string; isCurrent: boolean; from: IsoDateTime; to: IsoDateTime };
  /** Work and money of the whole month: devices received, devices delivered (by delivery date), payments collected. */
  activity: { received: number; delivered: number; collected: Piastres };
  repairs: { inRepair: number; ready: number; delivered: number; outstanding: Piastres; receivedToday: number; deliveredToday: number; collectedToday: Piastres };
  stock: { distinctItems: number; totalPieces: number; inventoryValue: Piastres; outOfStock: number; lowStock: number };
  alerts: StockAlertRow[];
  treasury: { capital: Piastres; profit: Piastres; monthProfit: Piastres };  // monthProfit = profit of the shown month; capital / profit are balances right now
  debtors: DebtorRow[];
  suppliers: { outstanding: Piastres; owingCount: number };
  /** When the last portable backup was taken (null = never). The home screen nags when it is old. */
  lastBackupAt: IsoDateTime | null;
  recent: Array<{ id: number; deviceCode: string; customerName: string | null; device: string; status: RepairStatus; total: Piastres; remaining: Piastres; receivedAt: IsoDateTime }>;
}

export const PERIOD_KINDS = ['today', 'yesterday', 'last7', 'month', 'last_month', 'custom'] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];
export const PERIOD_LABEL: Record<PeriodKind, string> = {
  today: 'اليوم', yesterday: 'أمس', last7: 'آخر 7 أيام', month: 'هذا الشهر', last_month: 'الشهر الماضي', custom: 'فترة مخصصة',
};

export interface ReportSummary {
  period: { kind: PeriodKind; from: IsoDateTime; to: IsoDateTime; days: number };
  repairs: { received: number; delivered: number; sales: Piastres; partsCost: Piastres; operationProfit: Piastres; collected: Piastres };
  treasury: {
    capital: { deposits: Piastres; withdrawals: Piastres; stockSpend: Piastres };
    profit: { earned: Piastres; withdrawn: Piastres; transferred: Piastres };
  };
  daily: Array<{ day: string; received: number; collected: Piastres; profit: Piastres }>;
  topItems: Array<{ itemId: number; name: string; brand?: string | null; quantity: number; revenue: Piastres; profit: Piastres }>;
  stock: DashboardData['stock'];
  lowStock: StockAlertRow[];
  debtors: DebtorRow[];
  supplierDebts: SupplierDebtRow[];
}
