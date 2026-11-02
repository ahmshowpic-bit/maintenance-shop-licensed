import { localDateKey } from '../../core/utils/dates';
import type { DashboardData, PeriodKind, ReportSummary } from '../../../../shared/types/reports';
import { cairoDayRange, cairoToday, dayKeys, resolveMonth, resolvePeriod } from './periods';
import type { ReportRepository } from './reports.repository';

const REPAIR_PROFIT_KINDS = ['repair_collection', 'repair_adjustment', 'repair_reversal'];

export class ReportService {
  constructor(private readonly repo: ReportRepository) {}

  /**
   * The home screen for one Cairo month (`monthKey` "YYYY-MM"; none = the current month).
   * Month-scoped: the repair counts, what customers still owe, the debtors list, the latest repairs (all by the month the device was RECEIVED —
   * a device never leaves its month) and the month's profit (by the month the money was collected). Balances (drawer, profit balance, stock,
   * suppliers) are "right now" figures and are the same whichever month is shown. Nothing here writes.
   */
  dashboard(now: Date = new Date(), monthKey?: string): DashboardData {
    const today = cairoDayRange(cairoToday(now));
    const month = resolveMonth(monthKey, now);
    const counts = this.repo.repairCounts(month.from, month.to);
    return {
      generatedAt: now.toISOString(),
      month: { key: month.key, isCurrent: month.isCurrent, from: month.from, to: month.to },
      activity: {
        received: this.repo.receivedBetween(month.from, month.to), delivered: this.repo.deliveredBetween(month.from, month.to),
        collected: this.repo.collectedBetween(month.from, month.to),
      },
      repairs: {
        ...counts, outstanding: this.repo.outstandingRepairs(month.from, month.to),
        receivedToday: this.repo.receivedBetween(today.from, today.to), deliveredToday: this.repo.deliveredBetween(today.from, today.to),
        collectedToday: this.repo.collectedBetween(today.from, today.to),
      },
      stock: this.repo.stockStats(),
      alerts: this.repo.stockAlerts(8),
      treasury: {
        capital: this.repo.balance('capital_transactions'), profit: this.repo.balance('profit_transactions'),
        monthProfit: this.repo.sumKind('profit_transactions', REPAIR_PROFIT_KINDS, month.from, month.to),
      },
      debtors: this.repo.debtors(5, month.from, month.to),
      suppliers: this.repo.suppliersOwed(),
      lastBackupAt: this.repo.lastBackupAt(),
      recent: this.repo.recentRepairs(6, month.from, month.to).map((r) => ({
        id: r.id, deviceCode: r.deviceCode, customerName: r.customerName, device: r.deviceModel || r.deviceType,
        status: r.status, total: r.total, remaining: r.remaining, receivedAt: r.receivedAt,
      })),
    };
  }

  /** One report for a period (Cairo days): repairs, money movement, day-by-day figures, best-selling parts, debts, low stock. */
  summary(kind: PeriodKind, custom?: { from?: string; to?: string }, now: Date = new Date()): ReportSummary {
    const p = resolvePeriod(kind, now, custom);
    const { from, to } = p;

    const daily = new Map(dayKeys(from, to).map((d) => [d, { day: d, received: 0, collected: 0, profit: 0 }]));
    for (const t of this.repo.receivedTimes(from, to)) { const d = daily.get(localDateKey(t)); if (d) d.received++; }
    for (const r of this.repo.paymentRows(from, to)) { const d = daily.get(localDateKey(r.at)); if (d) d.collected += r.amount; }
    for (const r of this.repo.repairProfitRows(from, to)) { const d = daily.get(localDateKey(r.at)); if (d) d.profit += r.amount; }

    const abs = Math.abs;
    return {
      period: p,
      repairs: { received: this.repo.receivedBetween(from, to), delivered: this.repo.deliveredBetween(from, to), ...this.repo.repairTotals(from, to), collected: this.repo.collectedBetween(from, to) },
      treasury: {
        capital: {
          deposits: this.repo.sumKind('capital_transactions', ['deposit'], from, to),
          withdrawals: abs(this.repo.sumKind('capital_transactions', ['withdraw'], from, to)),
          stockSpend: abs(this.repo.sumKind('capital_transactions', ['stock_purchase', 'supplier_payment'], from, to)),
        },
        profit: {
          earned: this.repo.sumKind('profit_transactions', REPAIR_PROFIT_KINDS, from, to),
          withdrawn: abs(this.repo.sumKind('profit_transactions', ['withdraw'], from, to)),
          transferred: abs(this.repo.sumKind('profit_transactions', ['transfer_to_capital'], from, to)),
        },
      },
      daily: [...daily.values()],
      topItems: this.repo.topItems(from, to, 10),
      stock: this.repo.stockStats(),
      lowStock: this.repo.stockAlerts(30),
      debtors: this.repo.debtors(10),
      supplierDebts: this.repo.supplierDebts(10),
    };
  }
}
