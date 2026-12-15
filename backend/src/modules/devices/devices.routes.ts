import { Router } from 'express';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { validate } from '../../core/middleware/validate';
import type { DevicesController } from './devices.controller';
import { S } from './devices.schema';

/**
 * Mounted at /api/repairs. Money is always integer piastres. Static paths are declared before "/:id".
 *
 *  GET    /                        list + filters (status, customerId, q, owing, from, to, page, pageSize)
 *  GET    /summary                 counts by status + totals
 *  POST   /quick                   «طياري»: record + deliver a walk-in job in one step
 *  GET    /by-code/:code           find by DV code ("DV-0012", "dv12" or "12")
 *  POST   /                        create repair (+ parts, + paidNow)
 *  GET    /:id                     full details (items, payments, status history, ledger totals)
 *  PATCH  /:id                     customer / device / problem / notes
 *  DELETE /:id?restoreStock=&reverseMoney=      both flags are REQUIRED
 *  POST   /:id/convert-quick       «طياري» → regular repair (تحت الصيانة, same DV code)
 *  PATCH  /:id/pricing             laborCost / discount | finalPrice
 *  PATCH  /:id/status              in_repair | ready | delivered
 *  POST   /:id/parts               add parts to an existing repair
 *  DELETE /:id/parts/:lineId?restoreStock=true
 *  POST   /:id/payments            customer payment
 *  PATCH  /:id/payments/:paymentId
 *  DELETE /:id/payments/:paymentId
 */
export function createDevicesRouter(c: DevicesController): Router {
  const r = Router();
  r.get('/', validate(S.list), h(c.list));
  r.get('/summary', h(c.summary));
  r.post('/quick', validate(S.createQuick), h(c.createQuick));
  r.get('/by-code/:code', validate(S.byCode), h(c.byCode));
  r.post('/', validate(S.create), h(c.create));

  // two copies of the same repair, found by the exchange: he decides, the program never folds them by itself
  r.post('/duplicates/:id/merge', validate(S.duplicate), h(c.mergeDuplicate));
  r.post('/duplicates/:id/leave', validate(S.duplicate), h(c.leaveDuplicate));

  r.get('/:id', validate(S.get), h(c.get));
  r.patch('/:id', validate(S.updateInfo), h(c.updateInfo));
  r.delete('/:id', validate(S.remove), h(c.remove));

  r.post('/:id/convert-quick', validate(S.convertQuick), h(c.convertQuick));
  r.patch('/:id/pricing', validate(S.updatePricing), h(c.updatePricing));
  r.patch('/:id/status', validate(S.changeStatus), h(c.changeStatus));

  r.post('/:id/parts', validate(S.addParts), h(c.addParts));
  r.delete('/:id/parts/:lineId', validate(S.removePart), h(c.removePart));

  r.post('/:id/payments', validate(S.addPayment), h(c.addPayment));
  r.patch('/:id/payments/:paymentId', validate(S.updatePayment), h(c.updatePayment));
  r.delete('/:id/payments/:paymentId', validate(S.deletePayment), h(c.deletePayment));
  return r;
}
