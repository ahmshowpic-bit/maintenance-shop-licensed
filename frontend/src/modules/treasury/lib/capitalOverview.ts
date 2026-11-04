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
 * The FIXED capital the owner decided on, against what the shop really holds (drawer + goods at cost = `total`).
 *  holds less than the figure → DEFICIT (عجز): settle it by depositing the missing cash, or lower the figure to what the shop holds.
 *  holds more than the figure → SURPLUS (زيادة): settle it by raising the figure, or taking the extra cash out.
 * No figure set (null) → no comparison at all.
 */
export interface CapitalGap { target: Piastres; deficit: Piastres; surplus: Piastres; balanced: boolean }

export function capitalGap(total: Piastres, target: Piastres | null | undefined): CapitalGap | null {
  if (target === null || target === undefined) return null;
  const diff = target - total;
  return { target, deficit: Math.max(0, diff), surplus: Math.max(0, -diff), balanced: diff === 0 };
}

/**
 * The bar for a fixed capital: cash | goods | missing part, in whole percent of whichever is larger (the figure or what the shop holds), so the three always add up to 100
 * (the last non-empty piece takes the rounding rest). A surplus has no missing part: cash + goods simply fill the bar.
 */
export function capitalBarShares(ov: CapitalOverview, gap: CapitalGap | null): { cash: number; goods: number; missing: number } {
  if (!gap) return { ...capitalShares(ov), missing: 0 };
  const cash = Math.max(0, ov.drawer);
  const goods = Math.max(0, ov.stock);
  const whole = cash + goods + gap.deficit;
  if (whole <= 0) return { cash: 0, goods: 0, missing: 0 };
  const c = Math.round((cash / whole) * 100);
  const g = Math.round((goods / whole) * 100);
  const m = gap.deficit > 0 ? Math.max(0, 100 - c - g) : 0;
  return { cash: c, goods: gap.deficit > 0 ? g : 100 - c, missing: m };
}
