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
  repairs: { inRepair: number; ready: number; delivered: number; /** delivered without being repaired («تعذّر الإصلاح»); not counted in `delivered` */ failed: number; outstanding: Piastres; receivedToday: number; deliveredToday: number; collectedToday: Piastres };
  stock: { distinctItems: number; totalPieces: number; inventoryValue: Piastres; outOfStock: number; lowStock: number };
  alerts: StockAlertRow[];
  treasury: { capital: Piastres; profit: Piastres; monthProfit: Piastres };  // monthProfit = profit of the shown month; capital / profit are balances right now
  debtors: DebtorRow[];
  suppliers: { outstanding: Piastres; owingCount: number };
  /** When the last portable backup was taken (null = never). The home screen nags when it is old. */
  lastBackupAt: IsoDateTime | null;
  recent: Array<{ id: number; deviceCode: string; customerName: string | null; device: string; status: RepairStatus; isFailed: boolean; total: Piastres; remaining: Piastres; receivedAt: IsoDateTime }>;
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

// ---------------------------------------------------------------- forecast & month comparison
/** One Cairo calendar month. Profit = what entered the profit ledger from repairs that month; sales = invoices of devices RECEIVED that month. */
export interface MonthStat {
  key: string; received: number; delivered: number; collected: Piastres; sales: Piastres; profit: Piastres;
  /** (sales − parts cost) / sales as a whole percent; null when there were no sales. */
  marginPct: number | null;
  isCurrent: boolean;
}
export interface ForecastPoint { key: string; expected: Piastres; low: Piastres; high: Piastres }
export type AdviceLevel = 'good' | 'warn' | 'info';
export interface Advice { id: string; level: AdviceLevel; text: string }
export type ForecastConfidence = 'low' | 'medium' | 'high';

export interface ForecastData {
  generatedAt: IsoDateTime;
  /** Oldest → newest; the last one is the month in progress. Months before the shop's first device are left out. */
  months: MonthStat[];
  current: {
    key: string; day: number; daysInMonth: number;
    profitSoFar: Piastres; projected: Piastres; projectedLow: Piastres; projectedHigh: Piastres;
    /** The same point (day of month) of the previous month, so a half month is never compared with a whole one. */
    vsPrevious: { profitNow: Piastres; profitPrevSamePoint: Piastres; receivedNow: number; receivedPrevSamePoint: number } | null;
    /** Average profit of the finished months, next to this month's projection. */
    vsAverage: { average: Piastres; projected: Piastres } | null;
  };
  next: ForecastPoint[];
  completeMonths: number;
  confidence: ForecastConfidence;
  advice: Advice[];
}

/** A list of operations behind one figure: `total` covers ALL of them, `rows` are the biggest / newest ones, `more` how many were left out. */
export interface Detail<T> { total: Piastres; rows: T[]; more: number }

/** A repair whose parts left the shelf (cost) but whose cost did not come back to the drawer (collected) by the same amount. net = collected − partsUsed. */
export interface CapitalRepairRow {
  repairId: number; deviceCode: string; deviceModel: string | null; deviceType: string; customerName: string | null;
  status: RepairStatus; isQuick: boolean; deleted: boolean; partsUsed: Piastres; collected: Piastres; net: Piastres;
  /** What the customer still owes on the whole repair (price − payments). */
  remaining: Piastres; receivedAt: IsoDateTime;
}
/** An unpaid (or part-paid) supplier invoice line. */
export interface CapitalSupplierRow { purchaseId: number; supplierId: number; supplierName: string; itemName: string; quantity: number; total: Piastres; paid: Piastres; remaining: Piastres; purchasedAt: IsoDateTime }
/** One drawer operation that moved money between the owner and the shop. amount is signed. */
export interface CapitalOwnerRow { id: number; kind: 'deposit' | 'withdraw' | 'profit_transfer' | 'adjustment'; amount: Piastres; note: string | null; createdAt: IsoDateTime }
/** A stock count correction («جرد»): quantity and value are signed. */
export interface CapitalStockAdjustRow { movementId: number; itemId: number; itemName: string; quantity: number; value: Piastres; note: string | null; createdAt: IsoDateTime }
/** An item whose CURRENT purchase price differs from the price its stock movements were booked at; value = the difference (signed). */
export interface CapitalPriceRow { itemId: number; itemName: string; quantity: number; value: Piastres }
export interface CapitalOpeningRow { itemId: number; itemName: string; quantity: number; value: Piastres }

/**
 * Everything the capital screen needs to say WHERE a gap between the capital and what the shop holds comes from, operation by operation.
 * Money in piastres. `drawer` + `stock` is what the shop holds.
 */
export interface CapitalFacts {
  drawer: Piastres; stock: Piastres;
  /** Tools and consumables the shop holds, at cost. They are deliberately OUT of `stock` (not stock), but they are still goods the shop owns. */
  tools: Piastres;
  /** Deposits − withdrawals + profit transfers ± «ضبط الرصيد» corrections (signed), with the operations themselves. */
  owner: Detail<CapitalOwnerRow>;
  /** Goods entered as opening stock (no drawer money moved). */
  opening: Detail<CapitalOpeningRow>;
  /** Still owed to suppliers = goods taken on credit; rows = the open invoice lines. */
  supplier: Detail<CapitalSupplierRow>;
  /** Repairs whose parts cost did not return to the drawer (net < 0) or came back without leaving the shelf (net > 0). */
  customers: Detail<CapitalRepairRow>;
  stockAdjust: Detail<CapitalStockAdjustRow>;
  priceChange: Detail<CapitalPriceRow>;
}
