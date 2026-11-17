import { useEffect, useRef, useState } from 'react';
import { Mascot } from './Mascot';
import { Ball, Bench, Bubble, Charger, Confetti, Counter, Door, Lamp } from './Props';
import { A, at, baseWorld, buildScene, cairoHour, cssPos, isSleepHour, pickScene, type Pose, type Pos, type Say, type Scene, type SceneName, type Step, type World } from './story';

interface View { p: Pos; face: 1 | -1; pose: Pose; say: Say | null; fx: 'confetti' | null; visible: boolean; travel: number; k: number }
const eff = (p: Pos): number => p[0] + p[1] * 8;          // rough "how far right" for direction and travel time
const rand = (a: number, b: number): number => a + Math.random() * (b - a);
const KEEP_AWAKE: SceneName[] = ['goToBed', 'wakeUp', 'sleep'];

function usePrefersReducedMotion(): boolean {
  const [reduce, setReduce] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = (): void => setReduce(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduce;
}

/**
 * The lock-screen stage: a quiet little world behind the lock UI (it never blocks a click except on the robot himself).
 * «فيكس» lives a whole day here: sleeps on his charger at night, wakes up, sweeps in the morning, repairs devices, runs to the
 * workshop door, plays with a ball in the afternoon. The real counts steer him: ready devices bring him to the counter (and
 * a confetti party when a new one turns ready), late ones make him hurry. Tap him for a reaction.
 */
export function LockMascotStage({ counts }: { counts: { ready: number; late: number } | null }) {
  const reduce = usePrefersReducedMotion();
  const [sleepyAtStart] = useState(() => isSleepHour(cairoHour()));
  const [view, setView] = useState<View>(() => sleepyAtStart
    ? { p: A.charger, face: 1, pose: 'sleep', say: null, fx: null, visible: true, travel: 0, k: 0 }
    : { p: reduce ? A.benchStand : at(50), face: 1, pose: 'idle', say: null, fx: null, visible: true, travel: 0, k: 0 });
  const [world, setWorld] = useState<World>(() => ({ ...baseWorld(!sleepyAtStart), ...(reduce && !sleepyAtStart ? { bench: 'fixed' as const } : {}) }));
  const [react, setReact] = useState<{ pose: Pose; say: Say } | null>(null);

  const worldRef = useRef(world);
  const posRef = useRef<Pos>(view.p);
  const asleepRef = useRef(sleepyAtStart);
  const lastRef = useRef<SceneName | null>(null);
  const urgentRef = useRef<SceneName | null>(null);
  const countsRef = useRef(counts);
  const baseline = useRef<{ ready: number; late: number } | null>(null);
  const pokeTimer = useRef(0);

  // real data → mood. The first loaded numbers are the baseline; later increases trigger a reaction scene.
  useEffect(() => {
    countsRef.current = counts;
    if (!counts) return;
    const b = baseline.current;
    if (b) {
      if (counts.ready > b.ready) urgentRef.current = 'celebrate';
      else if (counts.late > b.late) urgentRef.current = 'alarm';
    }
    baseline.current = counts;
  }, [counts]);

  // the director: plays one scene after another, forever (until the lock screen goes away)
  useEffect(() => {
    if (reduce) return;
    let alive = true;
    const timers = new Set<number>();
    const wait = (ms: number): Promise<void> => new Promise((res) => { const id = window.setTimeout(() => { timers.delete(id); res(); }, ms); timers.add(id); });
    const patch = (v: Partial<View>): void => { if (alive) setView((o) => ({ ...o, ...v })); };
    const commit = (next: World): void => { worldRef.current = next; if (alive) setWorld(next); };
    const applySet = (s: Step['set']): void => { if (s) commit({ ...worldRef.current, ...(typeof s === 'function' ? s(worldRef.current) : s) }); };

    const play = async (scene: Scene): Promise<void> => {
      for (const st of scene.steps) {
        while (document.hidden && alive) await wait(1000);     // nothing moves while the window is hidden
        if (!alive) return;
        if (!scene.urgent && urgentRef.current && !asleepRef.current && !KEEP_AWAKE.includes(scene.name)) break;
        applySet(st.set);
        if (st.vis === true) patch({ visible: true });
        if (st.to && (st.to[0] !== posRef.current[0] || st.to[1] !== posRef.current[1])) {
          const dist = Math.abs(eff(st.to) - eff(posRef.current));
          const ms = Math.max(350, Math.round(dist * 95 * (st.speed ?? 1)));
          const face: 1 | -1 = eff(st.to) >= eff(posRef.current) ? 1 : -1;
          posRef.current = st.to;
          patch({ p: st.to, face, pose: st.walk ?? 'walk', say: null, fx: null, travel: ms });
          await wait(ms);
          if (!alive) return;
        }
        setView((o) => ({ ...o, pose: st.pose ?? 'idle', say: st.say ?? null, fx: st.fx ?? null, k: o.k + 1, ...(st.face ? { face: st.face } : {}), ...(st.vis === false ? { visible: false } : {}) }));
        await wait(st.ms);
      }
      if (alive) {                                              // leave the stage tidy (the lamp and the bell keep their state)
        const keep = worldRef.current;
        commit({ ...baseWorld(keep.lamp), ring: keep.ring });
        patch({ visible: true });
      }
    };

    const main = async (): Promise<void> => {
      while (alive) {
        const h = cairoHour();
        if (isSleepHour(h)) {
          urgentRef.current = null;
          if (!asleepRef.current) { await play(buildScene('goToBed')); asleepRef.current = true; }
          else await play(buildScene('sleep'));
          continue;
        }
        if (asleepRef.current) { await play(buildScene('wakeUp')); asleepRef.current = false; continue; }
        const urgent = urgentRef.current; urgentRef.current = null;
        const c = countsRef.current ?? { ready: 0, late: 0 };
        const name: SceneName = urgent ?? pickScene(Math.random(), { hour: h, ready: c.ready, late: c.late, last: lastRef.current });
        lastRef.current = name;
        await play(buildScene(name));
        patch({ pose: 'idle', say: null, fx: null });
        await wait(rand(1500, 4000));
      }
    };
    void main();
    return () => { alive = false; timers.forEach((id) => window.clearTimeout(id)); };
  }, [reduce]);

  useEffect(() => () => window.clearTimeout(pokeTimer.current), []);
  const poke = (): void => {
    window.clearTimeout(pokeTimer.current);
    setReact(view.pose === 'sleep' ? { pose: 'yawn', say: 'zzz' } : { pose: 'cheer', say: 'heart' });
    pokeTimer.current = window.setTimeout(() => setReact(null), 1500);
  };

  const c = counts ?? { ready: 0, late: 0 };
  const pose = react?.pose ?? view.pose;
  const say = react ? react.say : view.say;
  return (
    <div className="lm-stage" data-dark={world.lamp ? '0' : '1'} aria-hidden="true">
      <Lamp on={world.lamp} at={A.lamp} />
      <div className="lm-floor" />
      <Charger charging={view.pose === 'sleep' || view.p === A.charger} />
      <Bench phone={world.bench} late={c.late} at={A.bench} />
      <Counter ready={c.ready} take={world.take} counterPhone={world.counterPhone} ring={world.ring} at={A.counter} />
      <Door open={world.door === 'open'} glow={world.glow} at={A.door} />
      <Ball ball={world.ball} />
      <div className="lm-dim" />
      <div className="lm-actor" style={{ transform: `translate3d(${cssPos(view.p)}, 0, 0)`, transitionDuration: `${view.travel}ms, 350ms`, opacity: view.visible ? 1 : 0 }}>
        <div className="lm-actor-in" style={{ transform: `scaleX(${view.face})` }} onClick={poke}>
          <Mascot pose={pose} hasPhone={world.carry} hasBroom={world.broom} />
        </div>
        {say && <Bubble key={`${view.k}-${say}`} say={say} />}
        {view.fx === 'confetti' && <Confetti key={view.k} />}
      </div>
    </div>
  );
}
