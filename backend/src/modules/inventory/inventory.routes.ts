import { Router } from 'express';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { validate } from '../../core/middleware/validate';
import type { InventoryController } from './inventory.controller';
import { S } from './inventory.schema';

/**
 * Mounted at /api/inventory. Money = integer piastres. Static paths are declared before "/:id".
 *  GET    /items                  list (q, categoryId, status=out|low|ok, page, pageSize)
 *  GET    /items/search           part picker (used by repairs)
 *  GET    /items/:id              details (+ compatible models)
 *  POST   /items                  create (+ openingQuantity → 'opening_balance' movement)
 *  PATCH  /items/:id              edit (quantity is never edited here)
 *  DELETE /items/:id              soft delete
 *  POST   /items/:id/adjust       stocktaking: { newQuantity, note }
 *  POST   /items/:id/purchase     rule 2a: buy from capital { quantity, unitCost, updatePurchasePrice, note }
 *  GET    /items/:id/movements    stock ledger of the item
 *  GET    /tools?q=&type=all|tool|consumable|low   the «الأدوات» section (tools + consumables with their source)
 *  GET    /tools/stats            its four counters
 *  POST   /tools/cash             cash purchase from outside the suppliers (paid from the drawer)
 *  GET    /stats  /alerts  /brands  /models?q=
 *  GET|POST /categories           PATCH|DELETE /categories/:id
 */
export function createInventoryRouter(c: InventoryController): Router {
  const r = Router();
  r.get('/items', validate(S.list), h(c.list));
  r.get('/items/search', validate(S.search), h(c.search));
  r.post('/items', validate(S.create), h(c.create));
  r.get('/items/:id', validate(S.get), h(c.get));
  r.patch('/items/:id', validate(S.update), h(c.update));
  r.delete('/items/:id', validate(S.remove), h(c.remove));
  r.post('/items/:id/adjust', validate(S.adjust), h(c.adjust));
  r.post('/items/:id/purchase', validate(S.purchase), h(c.purchase));
  r.get('/items/:id/movements', validate(S.movements), h(c.movements));

  r.get('/tools', validate(S.tools), h(c.tools));
  r.get('/tools/stats', h(c.toolsStats));
  r.post('/tools/cash', validate(S.cashPurchase), h(c.cashPurchase));

  r.get('/stats', h(c.stats));
  r.get('/alerts', h(c.alerts));
  r.get('/brands', h(c.brands));
  r.get('/models', validate(S.models), h(c.models));

  r.get('/categories', h(c.categories));
  r.post('/categories', validate(S.categoryCreate), h(c.createCategory));
  r.patch('/categories/:id', validate(S.categoryRename), h(c.renameCategory));
  r.delete('/categories/:id', validate(S.categoryRemove), h(c.removeCategory));
  return r;
}
