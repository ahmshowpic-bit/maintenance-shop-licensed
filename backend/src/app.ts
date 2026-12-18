import express, { type Express, type RequestHandler, type Router } from 'express';
import { createErrorHandler, notFoundHandler, type ErrorLogger } from './core/errors/errorHandler';
import { localCors } from './core/middleware/cors';
import { isFinancialMutation, isSyncWorthyMutation, nudgeInstantSync } from './core/sync/instantSync';

export interface AppOptions {
  routers: Record<string, Router>;
  /** Runs before every /api route: the session-token check goes here (server.ts, next steps). */
  guards?: RequestHandler[];
  /** Origins allowed to call the API from a browser context (the renderer). Omit only for tests that use no browser. */
  corsOrigins?: string[];
  logger?: ErrorLogger;
}

/** Express app = JSON parsing + guards + module routers under /api + JSON 404 + the central error handler. */
export function createApp(opts: AppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  if (opts.corsOrigins) app.use(localCors(opts.corsOrigins));     // before guards: preflight (OPTIONS) carries no token
  app.use(express.json({ limit: '1mb' }));

  const api = express.Router();
  // A committed local change leaves for the phone at once (~200ms debounce),
  // not on the next 5-second tick.
  api.use((req, res, next) => {
    res.on('finish', () => {
      if (res.statusCode < 400 && isSyncWorthyMutation(req.method, req.path)) nudgeInstantSync(isFinancialMutation(req.method, req.path));
    });
    next();
  });
  for (const g of opts.guards ?? []) api.use(g);
  for (const [prefix, router] of Object.entries(opts.routers)) api.use(prefix, router);
  api.use(notFoundHandler);

  app.use('/api', api);
  app.use(notFoundHandler);
  app.use(createErrorHandler(opts.logger));
  return app;
}
