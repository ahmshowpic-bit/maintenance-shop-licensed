import { describe, expect, it, vi } from 'vitest';
import { installUnhandledRejectionReporter } from '../src/lib/unhandledRejection';

describe('renderer unhandled rejection reporting', () => {
  it('sends bounded Error summaries and removes its global listener on cleanup', async () => {
    const listeners: Array<(event: PromiseRejectionEvent) => void> = [];
    const addEventListener = vi.fn((_type: string, fn: (event: PromiseRejectionEvent) => void) => { listeners.push(fn); });
    const removeEventListener = vi.fn((_type: string, fn: (event: PromiseRejectionEvent) => void) => { expect(fn).toBe(listeners[0]); });
    const target = { addEventListener, removeEventListener } as unknown as Window;
    const report = vi.fn(async (_message: string) => ({ recorded: true }));
    const cleanup = installUnhandledRejectionReporter(report, target);
    const handler = listeners[0];
    expect(handler).toBeDefined();
    handler!({ reason: new TypeError('renderer request failed') } as PromiseRejectionEvent);
    await Promise.resolve();
    expect(report).toHaveBeenCalledWith('TypeError: renderer request failed');

    const long = 'x'.repeat(5_000);
    handler!({ reason: long } as PromiseRejectionEvent);
    await Promise.resolve();
    expect(report.mock.calls[1]?.[0]).toHaveLength(1000);
    expect(report).toHaveBeenCalledTimes(2);
    cleanup();
    expect(removeEventListener).toHaveBeenCalledTimes(1);
  });

  it('does not stringify arbitrary rejected objects that could contain private data', async () => {
    const listeners: Array<(event: PromiseRejectionEvent) => void> = [];
    const target = {
      addEventListener: (_type: string, fn: (event: PromiseRejectionEvent) => void) => { listeners.push(fn); },
      removeEventListener: () => undefined,
    } as unknown as Window;
    const report = vi.fn(async (_message: string) => undefined);
    installUnhandledRejectionReporter(report, target);
    listeners[0]!({ reason: { customer: 'private' } } as unknown as PromiseRejectionEvent);
    await Promise.resolve();
    expect(report).toHaveBeenCalledWith('Unhandled promise rejection with a non-Error reason');
  });
});
