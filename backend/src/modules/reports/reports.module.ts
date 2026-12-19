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
  forecast: { query: z.strictObject({ months: z.coerce.number().int().min(3, 'أقل عدد شهور 3').max(24, 'أقصى عدد شهور 24').default(12) }) },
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

 *  GET /api/reports/forecast?months=3..24     month-by-month figures, profit forecast and advice (read-only statistics)
 *  GET /api/reports/capital-facts             recorded operations that explain the gap between the capital and what the shop holds
 *  GET /api/reports/summary?period=&from=&to= period = today | yesterday | last7 | month | last_month | custom (from/to = first/last day, inclusive)
 */
export function createReportsModule(deps: {
  db: Db;
  /** When shortages is not in the license, its rows never leave the backend (dashboard/summary stay usable). */
  hasFeature?: (feature: import('../../../../shared/types/license').LicenseFeatureName) => boolean;
}): { service: ReportService; dashboardRouter: Router; reportsRouter: Router } {
  const shortages = (): boolean => deps.hasFeature?.('shortages') ?? true;
  const service = new ReportService(new ReportRepository(deps.db));
  const dashboardRouter = Router();
  dashboardRouter.get('/', validate(S.dashboard), h((_req, res) => {
    const { query: q } = valid<typeof S.dashboard>(res);
    const data = service.dashboard(new Date(), q.month);
    ok(res, shortages() ? data : { ...data, alerts: [] });
  }));
  const reportsRouter = Router();
  reportsRouter.get('/summary', validate(S.summary), h((_req, res) => {
    const { query: q } = valid<typeof S.summary>(res);
    const data = service.summary(q.period, { ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}) });
    if (deps.hasFeature && !deps.hasFeature('reports')) {
      // Reports not entitled (profits opens with reports, so no profits-only state remains):
      // only the earned-profit figure leaves, nothing else.
      return ok(res, { treasury: { profit: { earned: data.treasury.profit.earned } } } as never);
    }
    ok(res, shortages() ? data : { ...data, lowStock: [] });
  }));
  reportsRouter.get('/forecast', validate(S.forecast), h((_req, res) => {
    const { query: q } = valid<typeof S.forecast>(res);
    ok(res, service.forecast(q.months));
  }));
  reportsRouter.get('/capital-facts', h((_req, res) => { ok(res, service.capitalFacts()); }));
  return { service, dashboardRouter, reportsRouter };
}
