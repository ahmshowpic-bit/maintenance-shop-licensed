import type { DrawerShortDetails, FundSource } from '@shared/types/treasury';
import { ApiError } from '@/api/client';

/**
 * The drawer pays for stock and suppliers. When it does not cover a spend the server answers 409 INSUFFICIENT_BALANCE with
 * DrawerShortDetails; the owner then chooses where the missing money comes from and the SAME request is sent again with `fundFrom`.
 * `withDrawerFunding` does that for every spending mutation in one place (see useInventoryWrite / useSupplierWrite).
 */
export function drawerShortOf(e: unknown): DrawerShortDetails | null {
  if (!(e instanceof ApiError) || e.code !== 'INSUFFICIENT_BALANCE') return null;
  const d = e.details as Partial<DrawerShortDetails> | undefined;
  if (!d || d.reason !== 'drawer_short' || typeof d.shortfall !== 'number') return null;
  return { reason: 'drawer_short', shortfall: d.shortfall, drawer: d.drawer ?? 0, profit: d.profit ?? 0 };
}

export type FundingPresenter = (d: DrawerShortDetails) => Promise<FundSource | null>;
let presenter: FundingPresenter | null = null;
/** The dialog host (mounted once in the app layout) registers itself here. */
export function setFundingPresenter(p: FundingPresenter | null): void { presenter = p; }

let pending: FundSource | null = null;
/** The API functions that spend from the drawer spread this into their request body: it is empty except for the one retry. */
export function fundField(): { fundFrom?: FundSource } {
  const f = pending;
  pending = null;
  return f ? { fundFrom: f } : {};
}

/** Wraps a spending mutation: on «الدرج ناقص» asks the owner (null = cancelled, the original error is thrown) and repeats the request with his choice. */
export function withDrawerFunding<V, R>(fn: (v: V) => Promise<R>): (v: V) => Promise<R> {
  return async (v) => {
    try {
      return await fn(v);
    } catch (e) {
      const short = drawerShortOf(e);
      if (!short || !presenter) throw e;
      const choice = await presenter(short);
      if (!choice) throw e;
      pending = choice;
      try { return await fn(v); } finally { pending = null; }
    }
  };
}
