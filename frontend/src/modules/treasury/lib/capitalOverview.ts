import type { Piastres } from '@/lib/money';

/** The shop's money in one picture: the drawer (cash) plus the goods on the shelf, and what is still owed to suppliers. Profits are NOT part of it. */
export interface CapitalOverview { drawer: Piastres; stock: Piastres; total: Piastres; supplierDebt: Piastres; net: Piastres }

export function capitalOverview(drawer: Piastres, stockValue: Piastres, supplierDebt: Piastres): CapitalOverview {
  const total = drawer + stockValue;
  return { drawer, stock: stockValue, total, supplierDebt, net: total - supplierDebt };
}

/** How the total splits between cash and goods, in whole percent for the picture (cash + goods = 100 when there is anything to split; both 0 otherwise). A negative drawer counts as 0 cash. */
export function capitalShares(ov: CapitalOverview): { cash: number; goods: number } {
  const cash = Math.max(0, ov.drawer);
  const goods = Math.max(0, ov.stock);
  const sum = cash + goods;
  if (sum <= 0) return { cash: 0, goods: 0 };
  const c = Math.round((cash / sum) * 100);
  return { cash: c, goods: 100 - c };
}
