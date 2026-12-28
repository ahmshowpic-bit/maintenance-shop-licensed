import { Router } from 'express';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { validate } from '../../core/middleware/validate';
import { SUP } from './parties.schema';
import { SuppliersController } from './suppliers.controller';
import { SupplierService, type SupplierServiceDeps } from './suppliers.service';

/**
 * Suppliers (mounted at /api/suppliers). Money = integer piastres.
 *  GET    /                      list with debt (q, owing=true)        GET /summary  { count, owingCount, totalPurchases, totalPaid, outstanding }
 *  POST   /   PATCH|DELETE /:id  create / edit / soft delete (refused while the supplier is owed money)
 *  GET    /:id                   one supplier + balance                GET /:id/statement  invoices + payments
 *  POST   /:id/purchases         invoice line { itemId? | itemName, quantity, unitCost, paidNow, purchasedAt?, note? }
 *  POST   /:id/invoices          whole invoice { lines:[{ itemId | newItem{name,categoryId,brand?,sellPrice} | itemName, quantity, unitCost }], paidNow, note? }
 *  DELETE /:id/purchases/:pid    delete an UNPAID invoice (stock it received is returned)
 *  GET    /:id/returns           every return this supplier received
 *  POST   /:id/returns           return { purchaseId, quantity, reason?, note? } — from the invoice line, capped at what it still holds
 *  POST   /:id/payments          settle { amount, note?, paidAt? } oldest invoice first; more than the debt is refused
 */
export function createSuppliersModule(deps: SupplierServiceDeps): { service: SupplierService; router: Router } {
  const service = new SupplierService(deps);
  const c = new SuppliersController(service);
  const r = Router();
  r.get('/', validate(SUP.list), h(c.list));
  r.get('/summary', h(c.summary));
  r.post('/', validate(SUP.create), h(c.create));
  r.get('/:id', validate(SUP.get), h(c.get));
  r.patch('/:id', validate(SUP.update), h(c.update));
  r.delete('/:id', validate(SUP.remove), h(c.remove));
  r.get('/:id/statement', validate(SUP.get), h(c.statement));
  r.post('/:id/purchases', validate(SUP.purchase), h(c.purchase));
  r.post('/:id/invoices', validate(SUP.invoice), h(c.invoice));
  r.delete('/:id/purchases/:purchaseId', validate(SUP.deletePurchase), h(c.deletePurchase));
  // a cancelled line is never gone: this brings it back (stock in again, balance counted again)
  r.post('/:id/purchases/:purchaseId/restore', validate(SUP.deletePurchase), h(c.restorePurchase));
  r.get('/:id/returns', validate(SUP.returns), h(c.returns));
  r.post('/:id/returns', validate(SUP.addReturn), h(c.addReturn));
  r.post('/:id/payments', validate(SUP.payment), h(c.payment));
  return { service, router: r };
}
