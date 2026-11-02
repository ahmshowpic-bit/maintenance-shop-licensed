import type { Request, Response } from 'express';
import { ok } from '../../core/http/response';
import { valid } from '../../core/middleware/validate';
import { C } from './parties.schema';
import type { CustomerService } from './parties.service';

export class CustomersController {
  constructor(private readonly svc: CustomerService) {}

  list = (_req: Request, res: Response): void => {
    const { query: q } = valid<typeof C.list>(res);
    const { rows, total } = this.svc.list({ q: q.q, owingOnly: q.owing, limit: q.pageSize, offset: (q.page - 1) * q.pageSize });
    ok(res, rows, { page: q.page, pageSize: q.pageSize, total });
  };
  summary = (_req: Request, res: Response): void => { ok(res, this.svc.summary()); };
  get = (_req: Request, res: Response): void => { ok(res, this.svc.get(valid<typeof C.get>(res).params.id)); };
  create = (_req: Request, res: Response): void => { ok(res, this.svc.create(valid<typeof C.create>(res).body), {}, 201); };
  update = (_req: Request, res: Response): void => {
    const { params, body } = valid<typeof C.update>(res);
    ok(res, this.svc.update(params.id, body));
  };
  pin = (_req: Request, res: Response): void => {
    const { params, body } = valid<typeof C.pin>(res);
    ok(res, this.svc.setPinned(params.id, body.pinned));
  };
  remove = (_req: Request, res: Response): void => {
    this.svc.remove(valid<typeof C.remove>(res).params.id);
    ok(res, { deleted: true });
  };
}
