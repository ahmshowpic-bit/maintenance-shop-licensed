import { describe, expect, it } from 'vitest';
import { A, buildScene, cairoHour, isSleepHour, pickScene, sceneWeights, type SceneName } from '../src/modules/settings/mascot/story';

const ALL: SceneName[] = ['repair', 'deliver', 'door', 'sweep', 'ball', 'peek', 'dance', 'look', 'trip', 'rush', 'celebrate', 'alarm', 'goToBed', 'wakeUp', 'sleep'];

describe('lock screen robot: time of day', () => {
  it('sleeps from 23:00 to 08:00 Cairo time', () => {
    expect([22, 23, 0, 3, 7, 8, 12].map(isSleepHour)).toEqual([false, true, true, true, true, false, false]);
  });
  it('reads the hour in Cairo, not in the machine zone', () => {
    expect(cairoHour(new Date('2026-11-16T10:30:00Z'))).toBe(12);   // UTC+2 in winter
    expect(cairoHour(new Date('2026-11-16T22:30:00Z'))).toBe(0);    // midnight is 0, never 24
  });
});

describe('lock screen robot: which scene plays next', () => {
  const ctx = { hour: 11, ready: 0, late: 0, last: null };
  it('never repeats the scene that just played', () => {
    for (let i = 0; i < 200; i++) expect(pickScene(Math.random(), { ...ctx, last: 'repair' })).not.toBe('repair');
  });
  it('visits the counter only when something is ready, and hurries only when something is late', () => {
    expect(sceneWeights(ctx).deliver).toBe(0);
    expect(sceneWeights(ctx).rush).toBe(0);
    expect(sceneWeights({ ...ctx, ready: 2 }).deliver).toBeGreaterThan(0);
    expect(sceneWeights({ ...ctx, late: 3 }).rush).toBeGreaterThan(sceneWeights({ ...ctx, late: 1 }).rush);
    for (let i = 0; i < 100; i++) expect(['deliver', 'rush']).not.toContain(pickScene(i / 100, ctx));
  });
  it('sweeps mostly in the morning and plays ball in the afternoon', () => {
    expect(sceneWeights({ ...ctx, hour: 9 }).sweep).toBeGreaterThan(sceneWeights({ ...ctx, hour: 15 }).sweep);
    expect(sceneWeights({ ...ctx, hour: 15 }).ball).toBeGreaterThan(sceneWeights({ ...ctx, hour: 9 }).ball);
  });
  it('covers the whole [0,1) range', () => {
    expect(pickScene(0, ctx)).toBeTruthy();
    expect(pickScene(0.999999, ctx)).toBeTruthy();
  });
});

describe('lock screen robot: scenes are well formed', () => {
  it.each(ALL)('%s has steps with sane timings and stays on stage', (name) => {
    const sc = buildScene(name);
    expect(sc.steps.length).toBeGreaterThan(0);
    for (const st of sc.steps) {
      expect(st.ms).toBeGreaterThanOrEqual(0);
      if (st.to) { expect(st.to[0]).toBeGreaterThan(-10); expect(st.to[0]).toBeLessThan(110); }
    }
  });
  it('only reaction scenes interrupt the others', () => {
    expect(ALL.filter((n) => buildScene(n).urgent).sort()).toEqual(['alarm', 'celebrate']);
  });
  it('the door scene opens the door before going in and ends with it closed', () => {
    const steps = buildScene('door').steps;
    const open = steps.findIndex((s) => typeof s.set === 'object' && s.set?.door === 'open');
    const inside = steps.findIndex((s) => s.vis === false);
    expect(open).toBeGreaterThanOrEqual(0);
    expect(open).toBeLessThan(inside);
    expect(steps.at(-1)?.set === undefined || (typeof steps.at(-1)?.set === 'object' && (steps.at(-1)?.set as { door?: string }).door !== 'open')).toBe(true);
  });
  it('going to bed ends asleep on the charger, with the light off', () => {
    const steps = buildScene('goToBed').steps;
    expect(steps.some((s) => typeof s.set === 'object' && s.set?.lamp === false)).toBe(true);
    expect(steps.some((s) => s.to === A.charger)).toBe(true);
    expect(steps.at(-1)?.pose).toBe('sleep');
  });
});
