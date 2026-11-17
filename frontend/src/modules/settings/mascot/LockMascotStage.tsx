import { Bench, Counter, Door, Lamp } from './Props';
import { A, baseWorld } from './story';

/**
 * The lock-screen stage: a quiet little still world behind the lock UI (it never blocks a click).
 * The robot and his charger were removed; the real counts still show on the bench (late) and the counter (ready),
 * and the door sign shows the shop name from the settings.
 */
export function LockMascotStage({ counts, shopName }: { counts: { ready: number; late: number } | null; shopName: string }) {
  const c = counts ?? { ready: 0, late: 0 };
  const world = { ...baseWorld(true), bench: 'broken' as const };
  return (
    <div className="lm-stage" data-dark="0" aria-hidden="true">
      <Lamp on={world.lamp} at={A.lamp} />
      <div className="lm-floor" />
      <Bench phone={world.bench} late={c.late} at={A.bench} />
      <Counter ready={c.ready} take={world.take} counterPhone={world.counterPhone} ring={world.ring} at={A.counter} />
      <Door open={false} glow={false} at={A.door} shopName={shopName} />
    </div>
  );
}
