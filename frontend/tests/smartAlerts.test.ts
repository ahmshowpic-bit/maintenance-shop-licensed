import type { RepairListRow } from '@shared/types/repairs';
import { describe, expect, it } from 'vitest';
import { buildAlerts, gotWorse } from '@/modules/notifications/lib/alerts';

const DAY = 86_400_000;
const row = (id: number, daysAgo: number, remaining = 0) =>
  ({ id, receivedAt: new Date(Date.now() - daysAgo * DAY).toISOString(), remaining }) as unknown as RepairListRow;
const none = { count: 0, total: 0 };

describe('buildAlerts', () => {
  it('stays empty when nothing needs attention', () => {
    expect(buildAlerts({ inRepair: [row(1, 0), row(2, 2)], ready: [], readyAllLoaded: true, debtors: none })).toEqual([]);
  });

  it('flags piled-up repairs: amber from 3 days, red from 7', () => {
    expect(buildAlerts({ inRepair: [row(1, 4)], ready: [], readyAllLoaded: true, debtors: none })[0]).toMatchObject({ id: 'stuck', tone: 'warning', count: 1 });
    expect(buildAlerts({ inRepair: [row(1, 4), row(2, 9)], ready: [], readyAllLoaded: true, debtors: none })[0]).toMatchObject({ id: 'stuck', tone: 'danger', count: 2 });
  });

  it('shows ready devices (green when fresh) with the amount owed, and debtors; most urgent first', () => {
    const a = buildAlerts({ inRepair: [row(1, 8)], ready: [row(2, 1, 5000), row(3, 0, 2500)], readyAllLoaded: true, debtors: { count: 3, total: 10000 } });
    expect(a.map((x) => x.id)).toEqual(['stuck', 'debtors', 'ready']);
    expect(a.find((x) => x.id === 'ready')).toMatchObject({ tone: 'success', count: 2 });
    expect(a.find((x) => x.id === 'ready')?.detail).toContain('مستحق');
  });
});

describe('gotWorse', () => {
  const cards = buildAlerts({ inRepair: [row(1, 4)], ready: [], readyAllLoaded: true, debtors: none });
  it('is quiet when nothing changed or things improved', () => {
    expect(gotWorse(new Map([['stuck', { count: 1, rank: 2 }]]), cards)).toBeNull();
    expect(gotWorse(new Map([['stuck', { count: 5, rank: 3 }]]), cards)).toBeNull();
  });
  it('fires on a new card, a higher count or a redder tone', () => {
    expect(gotWorse(new Map(), cards)?.id).toBe('stuck');
    expect(gotWorse(new Map([['stuck', { count: 0, rank: 2 }]]), cards)?.id).toBe('stuck');
    expect(gotWorse(new Map([['stuck', { count: 1, rank: 1 }]]), cards)?.id).toBe('stuck');
  });
});

describe('voice clips', () => {
  it('every clip an alert asks for exists in the recorded set, for any count and age', async () => {
    const { CLIPS, devicesClips, customersClips, adjClips, sinceClips } = await import('@/modules/notifications/lib/voiceClips');
    for (const n of [1, 2, 3, 10, 11, 12, 21, 40, 99, 100, 101, 500]) {
      const keys = [...devicesClips(n), ...customersClips(n), ...sinceClips(n), ...adjClips(n, 'late'), ...adjClips(n, 'ready')];
      for (const k of keys) expect(CLIPS[k], `clip ${k} for n=${n}`).toBeTruthy();
    }
    expect(CLIPS.today).toBeTruthy();
  });
});
