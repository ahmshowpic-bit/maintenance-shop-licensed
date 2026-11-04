import type { Request, Response } from 'express';
import { Router } from 'express';
import { ok } from '../../core/http/response';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { valid, validate } from '../../core/middleware/validate';
import { T } from './treasury.schema';
import type { TreasuryService } from './treasury.service';

/**
 * Mounted at /api/treasury. Money = integer piastres; the ledgers are append-only (corrections are new rows).
 *  GET  /summary                       balances + this month's movement (Africa/Cairo month)
 *  GET  /capital/transactions          ?kind&from&to&page&pageSize  (newest first, with running balance)
 *  POST /capital/deposit               { amount, note? }
 *  POST /capital/withdraw              { amount, note? }   refused above the capital balance
 *  POST /capital/adjust                { newBalance, note? }   books the difference
 *  PUT  /capital/target               { amount | null }   the FIXED capital figure (null = none); not a money movement
 *  GET  /profits/transactions          same filters
 *  POST /profits/withdraw              { amount, note? }   refused above the profit balance (rule 6)
 *  POST /profits/transfer              { amount, note? }   profit → capital, one transaction
 *  POST /profits/adjust                { newBalance, note? }
 */
export function createTreasuryRouter(svc: TreasuryService): Router {
  const r = Router();
  const page = (kind: 'capital' | 'profit') => (_req: Request, res: Response): void => {
    const { query: q } = valid<typeof T.capitalList>(res);
    const p = { ...(q.kind ? { kind: q.kind } : {}), ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}), limit: q.pageSize, offset: (q.page - 1) * q.pageSize };
    const { rows, total } = kind === 'capital' ? svc.capitalPage(p) : svc.profitPage(p);
    ok(res, rows, { page: q.page, pageSize: q.pageSize, total });
  };
  const money = (fn: (b: { amount: number; note?: string | null }) => unknown, status = 201) => (_req: Request, res: Response): void => {
    ok(res, fn(valid<typeof T.money>(res).body), {}, status);
  };
  const adjust = (fn: (b: { newBalance: number; note?: string | null }) => unknown) => (_req: Request, res: Response): void => {
    ok(res, fn(valid<typeof T.adjust>(res).body), {}, 201);
  };

  r.get('/summary', h((_req, res) => ok(res, svc.summary())));
  r.get('/capital/transactions', validate(T.capitalList), h(page('capital')));
  r.post('/capital/deposit', validate(T.money), h(money((b) => svc.deposit(b))));
  r.post('/capital/withdraw', validate(T.money), h(money((b) => svc.withdraw(b))));
  r.post('/capital/adjust', validate(T.adjust), h(adjust((b) => svc.adjustCapital(b))));
  r.put('/capital/target', validate(T.target), h((_req, res) => ok(res, svc.setCapitalTarget(valid<typeof T.target>(res).body))));
  r.get('/profits/transactions', validate(T.profitList), h(page('profit')));
  r.post('/profits/withdraw', validate(T.money), h(money((b) => svc.withdrawProfit(b))));
  r.post('/profits/transfer', validate(T.money), h(money((b) => svc.transferProfitToCapital(b))));
  r.post('/profits/adjust', validate(T.adjust), h(adjust((b) => svc.adjustProfit(b))));
  return r;
}
