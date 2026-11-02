import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../../core/database/connection';
import { ok } from '../../core/http/response';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { valid, validate } from '../../core/middleware/validate';
import { PERIOD_KINDS } from '../../../../shared/types/reports';
import { ReportRepository } from './reports.repository';
import { ReportService } from './reports.service';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'تاريخ غير صالح (YYYY-MM-DD)');
const S = {
  dashboard: { query: z.strictObject({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'شهر غير صالح (YYYY-MM)').optional() }) },
  summary: {
    query: z.strictObject({
      period: z.enum(PERIOD_KINDS, { error: 'فترة غير صالحة' }).default('month'),
      from: day.optional(),
      to: day.optional(),
    }),
  },
} as const;

/**
 * Read-only. Money = integer piastres; days are Africa/Cairo calendar days.
 *  GET /api/dashboard?month=YYYY-MM           the home screen for that month (none = this month; future months are refused)
 *  GET /api/reports/summary?period=&from=&to= period = today | yesterday | last7 | month | last_month | custom (from/to = first/last day, inclusive)
 */
export function createReportsModule(deps: { db: Db }): { service: ReportService; dashboardRouter: Router; reportsRouter: Router } {
  const service = new ReportService(new ReportRepository(deps.db));
  const dashboardRouter = Router();
  dashboardRouter.get('/', validate(S.dashboard), h((_req, res) => {
    const { query: q } = valid<typeof S.dashboard>(res);
    ok(res, service.dashboard(new Date(), q.month));
  }));
  const reportsRouter = Router();
  reportsRouter.get('/summary', validate(S.summary), h((_req, res) => {
    const { query: q } = valid<typeof S.summary>(res);
    ok(res, service.summary(q.period, { ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}) }));
  }));
  return { service, dashboardRouter, reportsRouter };
}
