import type { Response } from 'express';
import type { ApiMeta } from '../../../../shared/types/common';

/** Success envelope: { success:true, data, meta? }  (errors are produced only by errorHandler). */
export function ok<T>(res: Response, data: T, meta?: ApiMeta, status = 200): void {
  res.status(status).json(meta && Object.keys(meta).length ? { success: true, data, meta } : { success: true, data });
}
