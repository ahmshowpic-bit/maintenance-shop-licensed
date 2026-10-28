import { afterEach, describe, expect, it, vi } from 'vitest';
import { classify } from '@/modules/feedback/lib/classify';
import { installRewardSounds } from '@/modules/feedback/lib/installRewardSounds';
import type { WriteListener } from '@/api/client';

describe('classify', () => {
  it('maps the happy moments to their sound', () => {
    expect(classify('POST', '/repairs', {})).toBe('receive');
    expect(classify('PATCH', '/repairs/12/status', { status: 'delivered' })).toBe('deliver');
    expect(classify('PATCH', '/repairs/12/status', { status: 'ready' })).toBe('ready');
    expect(classify('POST', '/repairs/12/payments', {})).toBe('money');
    expect(classify('POST', '/suppliers/3/payments', {})).toBe('money');
    expect(classify('POST', '/treasury/capital/deposit', {})).toBe('money');
    for (const u of ['/customers', '/suppliers', '/inventory/items', '/suppliers/3/purchases', '/repairs/12/parts']) expect(classify('POST', u, {})).toBe('add');
  });
  it('stays silent for edits, deletes, withdrawals and moving a device back', () => {
    expect(classify('DELETE', '/customers/3', undefined)).toBeNull();
    expect(classify('PATCH', '/customers/3', {})).toBeNull();
    expect(classify('PATCH', '/repairs/12/status', { status: 'in_repair' })).toBeNull();
    expect(classify('POST', '/treasury/capital/withdraw', {})).toBeNull();
    expect(classify('GET', '/repairs', undefined)).toBeNull();
  });
});

describe('installRewardSounds', () => {
  afterEach(() => vi.useRealTimers());
  const setup = () => {
    vi.useFakeTimers();
    let emit: WriteListener = () => undefined;
    const play = vi.fn();
    const off = installRewardSounds(play, (fn) => { emit = fn; return () => undefined; });
    return { play, off, emit: (m: string, u: string, b?: unknown) => emit(m, u, b) };
  };

  it('plays only the best sound when saves land together (payment + delivery)', () => {
    const { play, emit } = setup();
    emit('POST', '/repairs/5/payments', {});
    emit('PATCH', '/repairs/5/status', { status: 'delivered' });
    vi.advanceTimersByTime(400);
    expect(play).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledWith('deliver');
  });

  it('plays one sound per separate action and none for silent saves', () => {
    const { play, emit } = setup();
    emit('PATCH', '/customers/1', {});
    vi.advanceTimersByTime(400);
    expect(play).not.toHaveBeenCalled();
    emit('POST', '/customers', {});
    vi.advanceTimersByTime(400);
    emit('POST', '/repairs', {});
    vi.advanceTimersByTime(400);
    expect(play.mock.calls).toEqual([['add'], ['receive']]);
  });

  it('stops after cleanup', () => {
    const { play, emit, off } = setup();
    emit('POST', '/repairs', {});
    off();
    vi.advanceTimersByTime(400);
    expect(play).not.toHaveBeenCalled();
  });
});
