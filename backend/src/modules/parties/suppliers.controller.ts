import type { Request, Response } from 'express';
import { ok } from '../../core/http/response';
import { valid } from '../../core/middleware/validate';
import { SUP } from './parties.schema';
import type { SupplierService } from './suppliers.service';

export class SuppliersController {
  constructor(private readonly svc: SupplierService) {}

  list = (_req: Request, res: Response): void => {
    const { query: q } = valid<typeof SUP.list>(res);
    const rows = this.svc.list(q.q, q.owing ?? false);
    ok(res, rows, { total: rows.length });
  };
  summary = (_req: Request, res: Response): void => { ok(res, this.svc.summary()); };
  get = (_req: Request, res: Response): void => { ok(res, this.svc.get(valid<typeof SUP.get>(res).params.id)); };
  statement = (_req: Request, res: Response): void => { ok(res, this.svc.statement(valid<typeof SUP.get>(res).params.id)); };
  create = (_req: Request, res: Response): void => { ok(res, this.svc.create(valid<typeof SUP.create>(res).body), {}, 201); };
  update = (_req: Request, res: Response): void => {
    const { params, body } = valid<typeof SUP.update>(res);
    ok(res, this.svc.update(params.id, body));
  };
  remove = (_req: Request, res: Response): void => {
    this.svc.remove(valid<typeof SUP.remove>(res).params.id);
    ok(res, { deleted: true });
  };
  purchase = (_req: Request, res: Response): void => {
    const { params, body } = valid<typeof SUP.purchase>(res);
    ok(res, this.svc.addPurchase(params.id, body), {}, 201);
  };
  invoice = (_req: Request, res: Response): void => {
    const { params, body } = valid<typeof SUP.invoice>(res);
    ok(res, this.svc.addInvoice(params.id, body), {}, 201);
  };
  /** Cancels a line: it stays in the statement marked «ملغي», its stock goes back out. Nothing is removed. */
  deletePurchase = (_req: Request, res: Response): void => {
    const { params } = valid<typeof SUP.deletePurchase>(res);
    this.svc.cancelPurchase(params.id, params.purchaseId);
    ok(res, { cancelled: true });
  };
  restorePurchase = (_req: Request, res: Response): void => {
    const { params } = valid<typeof SUP.deletePurchase>(res);
    this.svc.restorePurchase(params.id, params.purchaseId);
    ok(res, { restored: true });
  };
  returns = (_req: Request, res: Response): void => { ok(res, this.svc.listReturns(valid<typeof SUP.returns>(res).params.id)); };
  addReturn = (_req: Request, res: Response): void => {
    const { params, body } = valid<typeof SUP.addReturn>(res);
    ok(res, this.svc.addReturn(params.id, body), {}, 201);
  };
  payment = (_req: Request, res: Response): void => {
    const { params, body } = valid<typeof SUP.payment>(res);
    ok(res, this.svc.pay(params.id, body), {}, 201);
  };
}
