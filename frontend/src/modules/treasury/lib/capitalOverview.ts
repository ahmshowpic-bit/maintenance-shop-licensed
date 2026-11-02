import type { Piastres } from '@/lib/money';

/** The shop's money in one picture: the drawer (cash) plus the goods on the shelf, and what is still owed to suppliers. Profits are NOT part of it. */
export interface CapitalOverview { drawer: Piastres; stock: Piastres; total: Piastres; supplierDebt: Piastres; net: Piastres }

export function capitalOverview(drawer: Piastres, stockValue: Piastres, supplierDebt: Piastres): CapitalOverview {
  const total = drawer + stockValue;
  return { drawer, stock: stockValue, total, supplierDebt, net: total - supplierDebt };
}
