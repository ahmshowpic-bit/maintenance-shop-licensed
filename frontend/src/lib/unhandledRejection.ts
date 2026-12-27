export const MAX_RENDERER_DIAG_CHARS = 1000;

export function rejectionSummary(reason: unknown): string {
  const message = reason instanceof Error
    ? `${reason.name}: ${reason.message}`
    : typeof reason === 'string' ? reason : 'Unhandled promise rejection with a non-Error reason';
  return message.slice(0, MAX_RENDERER_DIAG_CHARS);
}

/** Report otherwise-unhandled renderer promise failures without allowing logging itself to reject. */
export function installUnhandledRejectionReporter(
  report: (message: string) => Promise<unknown>,
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
): () => void {
  const listener = (event: PromiseRejectionEvent): void => {
    void report(rejectionSummary(event.reason)).catch(() => undefined);
  };
  target.addEventListener('unhandledrejection', listener);
  return () => target.removeEventListener('unhandledrejection', listener);
}
