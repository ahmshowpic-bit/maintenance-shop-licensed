import type { RequestHandler } from 'express';

/**
 * CORS for the local API: ONLY the listed origins (the app's own renderer; in dev, the Vite server) get CORS headers.
 * A browser request carrying any other Origin is refused outright, so a web page open in the user's browser cannot
 * talk to the shop's local server (the session token is a second wall). Requests with no Origin (curl, tests) pass on.
 */
export function localCors(allowedOrigins: string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, res, next) => {
    const origin = req.header('origin');
    if (origin && !allowed.has(origin)) {
      res.status(403).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'مصدر الطلب غير مسموح' } });
      return;
    }
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Actor');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') { res.status(204).end(); return; }
    next();
  };
}
