import { describe, expect, it } from 'vitest';
import type { ReportSummary } from '@shared/types/reports';
import { buildReportCsv } from '../src/modules/reports/lib/reportCsv';

const summary: ReportSummary = {
  period: { kind: 'today', from: '2026-10-09T21:00:00.000Z', to: '2026-10-10T21:00:00.000Z', days: 1 },
  repairs: { received: 2, delivered: 1, sales: 90000, partsCost: 20000, operationProfit: 70000, collected: 60000 },
  treasury: { capital: { deposits: 500000, withdrawals: 0, stockSpend: 1000 }, profit: { earned: 40000, withdrawn: 10000, transferred: 0 } },
  daily: [{ day: '2026-10-10', received: 2, collected: 60000, profit: 40000 }],
  topItems: [{ itemId: 1, name: 'شاشة, "A12"', quantity: 2, revenue: 50000, profit: 30000 }],
  stock: { distinctItems: 2, totalPieces: 2, inventoryValue: 13000, outOfStock: 0, lowStock: 2 },
  lowStock: [{ itemId: 2, name: 'بطارية', quantity: 1, minQuantity: 1, stockStatus: 'low' }],
  debtors: [{ customerId: 1, name: 'أحمد', outstanding: 30000, repairsCount: 1 }],
  supplierDebts: [{ supplierId: 1, name: 'مورد', outstanding: 2000 }],
};

describe('report CSV export', () => {
  const csv = buildReportCsv(summary);
  it('starts with a BOM (Excel reads Arabic) and uses CRLF lines', () => {
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('\r\n');
  });
  it('writes money in pounds with 2 decimals', () => {
    expect(csv).toContain('المبيعات,900.00');
    expect(csv).toContain('2026-10-10,2,600.00,400.00');
    expect(csv).toContain('أحمد,300.00');
  });
  it('quotes cells that contain commas or quotes', () => {
    expect(csv).toContain('"شاشة, ""A12""",2,500.00,300.00');
  });
});
