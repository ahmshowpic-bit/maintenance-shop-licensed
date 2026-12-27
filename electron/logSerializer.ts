import { maskDiag } from '../backend/src/core/sync/diagnostics';

interface LoggableError extends Error {
  code?: unknown;
  status?: unknown;
  body?: unknown;
}

/** Convert nested Error objects to bounded, masked fields before app.log serializes them. */
export function serializeLogExtra(value: unknown): unknown {
  const seen = new WeakSet<object>();
  const visit = (item: unknown): unknown => {
    if (item instanceof Error) {
      const error = item as LoggableError;
      return {
        name: maskDiag(error.name),
        message: maskDiag(error.message),
        ...(typeof error.code === 'string' ? { code: maskDiag(error.code) } : {}),
        ...(typeof error.status === 'number' ? { status: error.status } : {}),
        ...(typeof error.body === 'string' ? { body: maskDiag(error.body) } : {}),
      };
    }
    if (Array.isArray(item)) {
      if (seen.has(item)) return '[circular]';
      seen.add(item);
      return item.slice(0, 50).map(visit);
    }
    if (item && typeof item === 'object') {
      if (seen.has(item)) return '[circular]';
      seen.add(item);
      return Object.fromEntries(Object.entries(item).slice(0, 50).map(([key, child]) => [key, visit(child)]));
    }
    return item;
  };
  return visit(value);
}
