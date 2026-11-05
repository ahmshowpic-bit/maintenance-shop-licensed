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

/**
 * The fixed capital (set by the owner) against what the shop actually holds: the drawer plus the goods at cost.
 * Holding less than the capital is a deficit (cover it with a deposit, or lower the capital); holding more is a surplus.
 */
export type CapitalGap =
  | { state: 'unset'; held: Piastres }
  | { state: 'balanced'; held: Piastres }
  | { state: 'short'; held: Piastres; amount: Piastres }
  | { state: 'over'; held: Piastres; amount: Piastres };

export function capitalGap(target: Piastres | null, drawer: Piastres, stock: Piastres): CapitalGap {
  const held = drawer + stock;
  if (target === null) return { state: 'unset', held };
  if (held < target) return { state: 'short', held, amount: target - held };
  if (held > target) return { state: 'over', held, amount: held - target };
  return { state: 'balanced', held };
}
