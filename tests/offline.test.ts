import { onlineManager } from '@tanstack/react-query';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../src/lib/queryClient';

const within = <T,>(p: Promise<T>, ms: number): Promise<T | 'stuck'> => Promise.race([p, new Promise<'stuck'>((r) => setTimeout(() => r('stuck'), ms))]);

describe('the app keeps working with no internet', () => {
  afterEach(() => onlineManager.setOnline(true));

  it('still loads data while the browser says it is offline', async () => {
    onlineManager.setOnline(false);
    const client = createQueryClient();
    expect(await within(client.fetchQuery({ queryKey: ['x'], queryFn: async () => 42 }), 500)).toBe(42);
  });

  it('still saves while the browser says it is offline', async () => {
    onlineManager.setOnline(false);
    const client = createQueryClient();
    const result = await within(client.getMutationCache().build(client, { mutationFn: async (n: number) => n + 1 }).execute(1), 500);
    expect(result).toBe(2);
  });

  it('is configured so for every query and every save', () => {
    const d = createQueryClient().getDefaultOptions();
    expect(d.queries?.networkMode).toBe('always');
    expect(d.mutations?.networkMode).toBe('always');
  });
});
