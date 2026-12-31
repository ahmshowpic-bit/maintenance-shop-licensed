import { Router, type ErrorRequestHandler } from 'express';
import { z } from 'zod';
import { ok } from '../../core/http/response';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { valid, validate } from '../../core/middleware/validate';
import { AppError } from '../../core/errors';
import { failureDetail, failureText } from '../../core/sync/failureText';
import { compareRulesRefusal } from '../../core/sync/firestoreClient';
import { clearSyncDiagBuffer, diagLegendText, maskDiag, recordSyncDiag, setSyncDiagEnabled, syncDiagOn, syncDiagTail, syncDiagText, syncDiagFacts } from '../../core/sync/diagnostics';
import type { ErrorLogger } from '../../core/errors/errorHandler';
import { SyncService } from './sync.service';

const S = {
  conflict: { body: z.strictObject({ id: z.number().int().positive(), choice: z.enum(['local', 'remote', 'dropped']) }) },
  notice: { body: z.strictObject({ id: z.number().int().positive(), choice: z.enum(['deleted-here', 'kept']) }) },
  dropped: { body: z.strictObject({ id: z.number().int().positive() }) },
  recover: { body: z.strictObject({ code: z.string().min(8).max(64) }) },
  compareResend: { body: z.strictObject({ rows: z.array(z.strictObject({ tbl: z.string().min(1).max(80), rowUid: z.string().min(1).max(128) })).max(500) }) },
  rendererRejection: { body: z.strictObject({ message: z.string().min(1).max(1000) }) },
} as const;

const compareRouteError = (route: string, logger?: ErrorLogger): ErrorRequestHandler => (err, req, res, _next) => {
  const message = compareRulesRefusal(err) ?? (err instanceof Error ? err.message : typeof err === 'string' ? err : String(err));
  const diagnostic = maskDiag(message);
  recordSyncDiag({ gate: route, outcome: 'failed', error: diagnostic });
  try { logger?.error({ route, method: req.method, message: diagnostic }, 'sync compare route failed'); } catch { /* logging never blocks the response */ }
  res.status(400).json({ success: false, error: { code: 'COMPARE_ROUTE_ERROR', message } });
};

/** Mounted at /api/sync. The exchange with the phone: what is waiting, the run, and his answers. */
export function createSyncRouter(svc: SyncService, logger?: ErrorLogger): Router {
  const r = Router();
  r.get('/', h(async (_req, res) => ok(res, await svc.status())));
  // The recorder he asked to be able to see, export and switch off. Read-only apart from its own flag and buffer.
  r.get('/diag', h(async (_req, res) => ok(res, { enabled: syncDiagOn(), lines: syncDiagTail(100) })));
  r.post('/diag/flag', h(async (req, res) => {
    const on = (req.body as { on?: unknown })?.on === true;
    setSyncDiagEnabled(on);
    recordSyncDiag({ gate: 'diagnostics', outcome: 'idle', error: `recorder ${on ? 'on' : 'off'}` });
    ok(res, { enabled: syncDiagOn() });
  }));
  r.post('/diag/clear', h(async (_req, res) => { clearSyncDiagBuffer(); ok(res, { cleared: true, enabled: syncDiagOn() }); }));
  r.post('/diag/renderer-rejection', validate(S.rendererRejection), h(async (_req, res) => {
    recordSyncDiag({ gate: 'renderer-unhandled', outcome: 'failed', error: valid<typeof S.rendererRejection>(res).body.message });
    ok(res, { recorded: true });
  }));
  r.get('/diag/export', h(async (_req, res) => { res.type('text/plain; charset=utf-8'); res.setHeader('Content-Disposition', 'attachment; filename="sync-diagnostics.txt"'); res.send(`${await svc.diagnosticsHeader()}\n${diagLegendText()}\n\n=== البيانات ===\n${syncDiagText(200)}\n\n${await svc.diagnosticsFacts()}`); }));
  // «مقارنة الجهازين»: what this device holds, table by table, and the five figures the home screen shows
  r.get('/attention', h(async (_req, res) => ok(res, await svc.attention())));
  r.get('/headline-mismatches', h(async (_req, res) => ok(res, await svc.headlineMismatches())));
  r.get('/compare', h(async (req, res) => {
    const month = typeof req.query.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month) ? req.query.month : undefined;
    ok(res, await svc.compare(month));
  }));
  r.post('/run', h(async (_req, res) => {
    try { ok(res, await svc.run()); } catch (e) {
      if (e instanceof AppError) throw e;
      // A screen's call gives up after eight seconds; the exchange does not. Reporting that as a failed exchange told
      // him his sync had failed while it was working, and hid the reason. A timeout means «still working», and the card
      // says so; a real failure carries its own raw text into the log beside the sentence.
      if (/sync engine is busy|did not answer|still running/i.test(String((e as Error)?.message ?? ''))) {
        ok(res, { started: true, running: true });
        return;
      }
      try { logger?.error({ route: 'run', detail: failureDetail(e) }, 'sync run failed'); } catch { /* logging never blocks the response */ }
      throw new AppError('CONFLICT', failureText(e), 502);
    }
  }));
  r.get('/compare-resend', h(async (req, res) => {
    const sessionId = typeof req.query.session === 'string' ? req.query.session : '';
    if (!sessionId) throw new AppError('VALIDATION_ERROR', 'أدخل معرّف جلسة المقارنة.', 422);
    ok(res, await svc.compareResendRead(sessionId));
  }), compareRouteError('compare-resend-read', logger));
  r.post('/compare-resend/session', h(async (_req, res) => ok(res, await svc.compareResendCreate())), compareRouteError('compare-resend-session-create', logger));
  r.post('/compare-resend/:session/publish', h(async (req, res) => ok(res, await svc.compareResendPublish(String(req.params.session ?? '')))), compareRouteError('compare-resend-publish', logger));
  r.post('/compare-resend/resend', validate(S.compareResend), h(async (_req, res) => ok(res, await svc.compareResendRows(valid<typeof S.compareResend>(res).body.rows))), compareRouteError('compare-resend-resend', logger));
  r.get('/recent', h(async (_req, res) => ok(res, await svc.recent())));
  r.get('/duplicates', h(async (_req, res) => ok(res, await svc.duplicates())));
  r.get('/conflicts', h(async (_req, res) => ok(res, await svc.conflicts())));
  r.get('/reports', h(async (_req, res) => ok(res, await svc.reports())));
  r.post('/reports/seen', h(async (_req, res) => ok(res, await svc.reportsSeen())));
  r.get('/notices', h(async (_req, res) => ok(res, await svc.notices())));
  r.get('/dropped', h(async (_req, res) => ok(res, await svc.dropped())));
  r.post('/dropped/dismiss', validate(S.dropped), h(async (_req, res) => {
    try { ok(res, await svc.dismissSuspect(valid<typeof S.dropped>(res).body.id)); }
    catch { throw new AppError('VALIDATION_ERROR', 'أُغلق هذا التنبيه من قبل.', 422); }
  }));
  r.post('/dropped/restore', validate(S.dropped), h(async (_req, res) => ok(res, await svc.restoreDropped(valid<typeof S.dropped>(res).body.id))));
  r.post('/conflicts/resolve', validate(S.conflict), h(async (_req, res) => ok(res, await svc.resolveConflict(valid<typeof S.conflict>(res).body.id, valid<typeof S.conflict>(res).body.choice))));
  r.post('/notices/resolve', validate(S.notice), h(async (_req, res) => ok(res, await svc.resolveNotice(valid<typeof S.notice>(res).body.id, valid<typeof S.notice>(res).body.choice))));
  // pairing a new phone: show the code here, type it on the phone; the old phone is fenced at once
  r.post('/pairing/code', h(async (_req, res) => ok(res, await svc.startPairing())));
  // recovery after a format, with the offline code; the new code is shown once in the status
  r.post('/recovery', validate(S.recover), h(async (_req, res) => ok(res, await svc.recover(valid<typeof S.recover>(res).body.code))));
  r.post('/recovery/saved', h(async (_req, res) => ok(res, await svc.confirmRecoverySaved())));
  r.get('/review', h(async (_req, res) => ok(res, await svc.review())));
  r.post('/review/seen', h(async (_req, res) => ok(res, await svc.reviewSeen())));
  r.post('/review/:id/resolve', h(async (req, res) => ok(res, await svc.reviewResolve(Number(req.params.id), (req.body as {choice?:string})?.choice === 'lost' ? 'lost' : 'kept'))));
  return r;
}
