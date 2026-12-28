import type { Request, Response } from 'express';
import { ok } from '../../core/http/response';
import { valid } from '../../core/middleware/validate';
import { S } from './inventory.schema';
import type { InventoryService } from './inventory.service';

export class InventoryController {
  constructor(private readonly svc: InventoryService) {}

  search = (_req: Request, res: Response): void => {
    const { query: q } = valid<typeof S.search>(res);
    ok(res, this.svc.search({ q: q.q, categoryId: q.categoryId, inStockOnly: q.inStockOnly, limit: q.limit, ...(q.kinds ? { kinds: q.kinds } : {}) }));
  };

  list = (_req: Request, res: Response): void => {
    const { query: q } = valid<typeof S.list>(res);
    const { rows, total } = this.svc.list({ q: q.q, categoryId: q.categoryId, stockStatus: q.status, limit: q.pageSize, offset: (q.page - 1) * q.pageSize, ...(q.kind ? { kind: q.kind } : {}) });
    ok(res, rows, { page: q.page, pageSize: q.pageSize, total });
  };
  get = (_req: Request, res: Response): void => { ok(res, this.svc.getItem(valid<typeof S.get>(res).params.id)); };
  create = (_req: Request, res: Response): void => { ok(res, this.svc.create(valid<typeof S.create>(res).body), {}, 201); };
  update = (_req: Request, res: Response): void => {
    const { params, body } = valid<typeof S.update>(res);
    ok(res, this.svc.update(params.id, body));
  };
  remove = (_req: Request, res: Response): void => {
    this.svc.remove(valid<typeof S.remove>(res).params.id);
    ok(res, { deleted: true });
  };
  adjust = (_req: Request, res: Response): void => {
    const { params, body } = valid<typeof S.adjust>(res);
    ok(res, this.svc.adjust(params.id, body));
  };
  purchase = (_req: Request, res: Response): void => {
    const { params, body } = valid<typeof S.purchase>(res);
    ok(res, this.svc.purchaseFromCapital(params.id, body), {}, 201);
  };
  movements = (_req: Request, res: Response): void => {
    const { params, query: q } = valid<typeof S.movements>(res);
    const { rows, total } = this.svc.movements(params.id, q.page, q.pageSize);
    ok(res, rows, { page: q.page, pageSize: q.pageSize, total });
  };

  stats = (_req: Request, res: Response): void => { ok(res, this.svc.stats()); };
  tools = (_req: Request, res: Response): void => {
    const { query: q } = valid<typeof S.tools>(res);
    const { rows, total } = this.svc.tools({ q: q.q, type: q.type, limit: q.pageSize, offset: (q.page - 1) * q.pageSize });
    ok(res, rows, { page: q.page, pageSize: q.pageSize, total });
  };
  toolsStats = (_req: Request, res: Response): void => { ok(res, this.svc.toolsStats()); };
  cashPurchase = (_req: Request, res: Response): void => { ok(res, this.svc.cashPurchase(valid<typeof S.cashPurchase>(res).body), {}, 201); };
  alerts = (_req: Request, res: Response): void => { ok(res, this.svc.alerts()); };
  brands = (_req: Request, res: Response): void => { ok(res, this.svc.brands()); };
  models = (_req: Request, res: Response): void => {
    const { query: q } = valid<typeof S.models>(res);
    ok(res, this.svc.suggestModels(q.q, q.limit));
  };

  categories = (_req: Request, res: Response): void => { ok(res, this.svc.listCategories()); };
  createCategory = (_req: Request, res: Response): void => {
    const { body } = valid<typeof S.categoryCreate>(res);
    ok(res, this.svc.createCategory(body.name, body.isScreen), {}, 201);
  };
  renameCategory = (_req: Request, res: Response): void => {
    const { params, body } = valid<typeof S.categoryRename>(res);
    ok(res, this.svc.renameCategory(params.id, body.name));
  };
  removeCategory = (_req: Request, res: Response): void => {
    this.svc.removeCategory(valid<typeof S.categoryRemove>(res).params.id);
    ok(res, { deleted: true });
  };
}
