/**
 * The story of «فيكس», the little repair robot that lives on the lock screen.
 * Pure data + pure functions (no React), so the daily story can be unit-tested:
 *  - where things stand on the stage (positions),
 *  - the scenes (lists of steps),
 *  - which scene plays next (by hour of the day and the real ready / late counts).
 */
export type Pose = 'idle' | 'walk' | 'run' | 'work' | 'cheer' | 'sleep' | 'yawn' | 'panic' | 'wave' | 'nudge' | 'carry' | 'sweep' | 'inspect' | 'dance' | 'trip' | 'press';
export type Say = 'heart' | 'check' | 'sparkles' | 'search' | 'alert' | 'bell' | 'zzz' | 'clock' | 'wrench';

/** A spot on the stage: `vw` percent of the screen width plus `u` robot-heights (so it scales with the robot). */
export type Pos = readonly [vw: number, u: number];
export const at = (vw: number, u = 0): Pos => [vw, u];
export const cssPos = (p: Pos): string => `calc(${p[0]}vw + ${p[1]} * var(--u))`;

export const A = {
  charger: at(6),
  bench: at(24), benchStand: at(24, -1.25),
  lamp: at(36), lampStand: at(36, 0.85),
  counter: at(76), counterStand: at(76, -1.35),
  door: at(92), doorStand: at(92, -1.15),
} as const;

export interface World {
  door: 'open' | 'closed';
  lamp: boolean;                          // room light: off at night
  bench: 'none' | 'broken' | 'fixed';     // the phone on the workbench
  carry: boolean;                         // holding a phone
  broom: boolean;
  take: boolean;                          // one of the ready phones is in his hands
  counterPhone: boolean;                  // a freshly repaired phone put on the counter
  glow: boolean;                          // light in the workshop window (working inside)
  ring: number;                           // bell counter (changes = the bell rings)
  ball: { p: Pos; k: number } | null;
}
export const baseWorld = (lamp: boolean): World => ({ door: 'closed', lamp, bench: 'none', carry: false, broom: false, take: false, counterPhone: false, glow: false, ring: 0, ball: null });

export interface Step {
  to?: Pos;                                // walk here first
  walk?: Pose;                             // pose while walking (default 'walk')
  speed?: number;                          // < 1 = faster
  face?: 1 | -1;                           // facing after arriving (default: the walking direction)
  pose?: Pose;
  say?: Say;
  fx?: 'confetti';
  vis?: boolean;                           // true: appear before the step; false: disappear after arriving
  set?: Partial<World> | ((w: World) => Partial<World>);
  ms: number;                              // how long to stay in the pose
}
export type SceneName = 'repair' | 'deliver' | 'door' | 'sweep' | 'ball' | 'peek' | 'dance' | 'look' | 'trip' | 'rush' | 'celebrate' | 'alarm' | 'goToBed' | 'wakeUp' | 'sleep';
export interface Scene { name: SceneName; steps: Step[]; urgent?: boolean }

const ring = (w: World): Partial<World> => ({ ring: w.ring + 1 });

export function buildScene(name: SceneName): Scene {
  const s = (steps: Step[], urgent = false): Scene => ({ name, steps, urgent });
  switch (name) {
    case 'repair': return s([
      { to: A.benchStand, face: 1, pose: 'idle', ms: 500, set: { bench: 'broken' } },
      { pose: 'inspect', ms: 1800, say: 'search' },
      { pose: 'work', ms: 4600 },
      { pose: 'cheer', ms: 1500, say: 'check', set: { bench: 'fixed' } },
      { pose: 'carry', ms: 500, set: { bench: 'none', carry: true } },
      { to: A.counterStand, walk: 'carry', pose: 'carry', face: 1, ms: 500 },
      { pose: 'press', ms: 700, set: (w) => ({ carry: false, counterPhone: true, ...ring(w) }), say: 'bell' },
      { pose: 'cheer', ms: 2200, fx: 'confetti', say: 'heart' },
      { pose: 'idle', ms: 700, set: { counterPhone: false } },
    ]);
    case 'deliver': return s([
      { to: A.counterStand, face: 1, pose: 'idle', ms: 500 },
      { pose: 'carry', ms: 900, say: 'check', set: { take: true, carry: true } },
      { to: at(58), walk: 'carry', pose: 'carry', ms: 1500 },
      { pose: 'cheer', ms: 1400, say: 'heart' },
      { to: A.counterStand, walk: 'carry', pose: 'carry', face: 1, ms: 500 },
      { pose: 'idle', ms: 700, set: { take: false, carry: false }, say: 'sparkles' },
    ]);
    case 'door': return s([
      { to: A.doorStand, face: 1, pose: 'idle', ms: 400 },
      { pose: 'press', ms: 700, set: { door: 'open' } },
      { to: A.door, vis: false, pose: 'idle', ms: 250, speed: 0.8 },
      { pose: 'idle', ms: 800, set: { door: 'closed' } },
      { pose: 'idle', ms: 4000, set: { glow: true } },
      { pose: 'idle', ms: 700, set: { door: 'open', glow: false } },
      { vis: true, pose: 'carry', face: -1, ms: 500, set: { carry: true } },
      { to: A.doorStand, walk: 'carry', pose: 'carry', ms: 400, set: { door: 'closed' } },
      { to: A.benchStand, walk: 'carry', pose: 'carry', face: 1, ms: 400 },
      { pose: 'cheer', ms: 1500, say: 'check', set: { carry: false, bench: 'fixed' } },
      { pose: 'idle', ms: 600, say: 'heart' },
    ]);
    case 'sweep': return s([
      { to: at(30), walk: 'sweep', pose: 'sweep', ms: 200, set: { broom: true } },
      { to: at(70), walk: 'sweep', pose: 'sweep', ms: 200 },
      { to: at(46), walk: 'sweep', pose: 'sweep', ms: 200 },
      { pose: 'idle', ms: 900, say: 'sparkles', set: { broom: false } },
    ]);
    case 'ball': return s([
      { to: at(41), face: 1, pose: 'idle', ms: 300, set: { ball: { p: at(48), k: 1 } } },
      { pose: 'nudge', ms: 650, set: { ball: { p: at(54), k: 2 } } },
      { to: at(47), pose: 'nudge', ms: 650, set: { ball: { p: at(60), k: 3 } } },
      { to: at(53), pose: 'nudge', ms: 650, set: { ball: { p: at(65), k: 4 } } },
      { pose: 'cheer', ms: 1400, say: 'sparkles' },
      { to: at(50), face: 1, pose: 'idle', ms: 300, set: { ball: null } },
    ]);
    case 'peek': return s([
      { to: at(106), pose: 'idle', ms: 1200 },
      { to: at(98.2), face: -1, pose: 'wave', ms: 2200, say: 'sparkles' },
      { pose: 'idle', ms: 900 },
      { to: at(106), ms: 900 },
      { to: at(72), face: -1, pose: 'idle', ms: 400 },
    ]);
    case 'dance': return s([
      { to: at(44), pose: 'idle', ms: 300 },
      { pose: 'dance', ms: 4200, say: 'sparkles' },
      { pose: 'idle', ms: 500 },
    ]);
    case 'look': return s([
      { to: at(30 + Math.round(Math.random() * 30)), pose: 'idle', ms: 500 },
      { pose: 'inspect', ms: 2600, say: 'search' },
      { pose: 'idle', ms: 700 },
    ]);
    case 'trip': return s([
      { to: at(58), pose: 'idle', ms: 100 },
      { pose: 'trip', ms: 1500, say: 'alert' },
      { pose: 'idle', ms: 900, say: 'sparkles' },
    ]);
    case 'rush': return s([       // there are late devices: he hurries
      { to: A.benchStand, walk: 'run', speed: 0.45, face: 1, pose: 'panic', ms: 600, say: 'alert', set: { bench: 'broken' } },
      { pose: 'work', ms: 2600, say: 'clock' },
      { to: A.doorStand, walk: 'run', speed: 0.45, face: 1, pose: 'idle', ms: 150 },
      { pose: 'press', ms: 350, set: { door: 'open' } },
      { to: A.door, walk: 'run', speed: 0.45, vis: false, pose: 'idle', ms: 150 },
      { pose: 'idle', ms: 1300, set: { door: 'closed', glow: true } },
      { pose: 'idle', ms: 300, set: { door: 'open', glow: false } },
      { vis: true, pose: 'carry', face: -1, ms: 200, set: { carry: true } },
      { to: A.benchStand, walk: 'run', speed: 0.45, face: 1, pose: 'carry', ms: 250, set: { door: 'closed' } },
      { pose: 'work', ms: 2400, say: 'wrench', set: { carry: false } },
      { pose: 'cheer', ms: 1500, say: 'check', set: { bench: 'fixed' } },
      { pose: 'idle', ms: 1000, say: 'heart' },
    ]);
    case 'celebrate': return s([  // a device just became ready
      { to: A.counterStand, walk: 'run', speed: 0.5, face: 1, pose: 'press', ms: 600, set: ring },
      { pose: 'cheer', ms: 2800, fx: 'confetti', say: 'heart' },
      { pose: 'idle', ms: 500 },
    ], true);
    case 'alarm': return s([      // a device just became late
      { pose: 'panic', ms: 1700, say: 'alert' },
      { to: A.benchStand, walk: 'run', speed: 0.5, face: 1, pose: 'panic', ms: 900, say: 'clock', set: { bench: 'broken' } },
      { pose: 'work', ms: 2400, say: 'wrench' },
    ], true);
    case 'goToBed': return s([
      { to: A.lampStand, face: -1, pose: 'idle', ms: 500 },
      { pose: 'press', ms: 800, set: { lamp: false } },
      { to: A.charger, pose: 'yawn', ms: 2600 },
      { face: 1, pose: 'sleep', ms: 2500, say: 'zzz' },
    ]);
    case 'wakeUp': return s([
      { pose: 'sleep', ms: 700 },
      { pose: 'yawn', ms: 2800 },
      { pose: 'idle', ms: 700, say: 'sparkles' },
      { to: A.lampStand, face: -1, pose: 'idle', ms: 300 },
      { pose: 'press', ms: 800, set: { lamp: true } },
      { pose: 'idle', ms: 700, say: 'heart' },
    ]);
    case 'sleep': return s([
      { pose: 'sleep', ms: 7000, say: 'zzz' },
      { pose: 'sleep', ms: 6000 },
      { pose: 'sleep', ms: 5000, say: 'heart' },
    ]);
  }
}

// ---------- time of day ----------
const TZ = 'Africa/Cairo';
const hourFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: TZ });
export const SLEEP_FROM = 23;            // the robot goes to bed at 23:00 ...
export const SLEEP_TO = 8;               // ... and wakes at 08:00 (Cairo time)
export const cairoHour = (now: Date = new Date()): number => Number(hourFmt.format(now)) % 24;
export const isSleepHour = (h: number): boolean => h >= SLEEP_FROM || h < SLEEP_TO;

export type DayScene = 'repair' | 'deliver' | 'door' | 'sweep' | 'ball' | 'peek' | 'dance' | 'look' | 'trip' | 'rush';
export interface PickCtx { hour: number; ready: number; late: number; last: SceneName | null }

/** Weights of the daytime scenes: the morning sweeps, the afternoon plays, ready devices bring him to the counter, late ones make him hurry. */
export function sceneWeights({ hour, ready, late }: Omit<PickCtx, 'last'>): Record<DayScene, number> {
  return {
    repair: 3, door: 2, peek: 1, look: 1, trip: 0.6,
    sweep: hour >= 8 && hour < 12 ? 3 : 0.7,
    ball: hour >= 13 && hour < 17 ? 2 : 0.5,
    dance: late === 0 ? 1 : 0.3,
    deliver: ready > 0 ? 2.5 : 0,
    rush: late >= 3 ? 4 : late > 0 ? 1 : 0,
  };
}

/** `r` is a random number in [0, 1). Never repeats the scene that just played. */
export function pickScene(r: number, ctx: PickCtx): DayScene {
  const w = sceneWeights(ctx);
  const names = (Object.keys(w) as DayScene[]).filter((n) => n !== ctx.last && w[n] > 0);
  const total = names.reduce((a, n) => a + w[n], 0);
  let x = r * total;
  for (const n of names) { x -= w[n]; if (x < 0) return n; }
  return names[names.length - 1] ?? 'repair';
}
