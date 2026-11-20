import { Bench, Lamp } from './Props';
import { A, at, baseWorld } from './story';

/**
 * The lock-screen stage: a quiet little still world behind the lock UI (it never blocks a click).
 * No robot, charger or door: just the lamp and the workbench (with a cup of coffee).
 * The late count still shows on the bench.
 */
const LAMP_AT = at(9);

export function LockMascotStage({ counts }: { counts: { ready: number; late: number } | null }) {
  const c = counts ?? { ready: 0, late: 0 };
  const world = { ...baseWorld(true), bench: 'broken' as const };
  return (
    <div className="lm-stage" data-dark="0" aria-hidden="true">
      <Lamp on={world.lamp} at={LAMP_AT} />
      <div className="lm-floor" />
      <Bench phone={world.bench} late={c.late} at={A.bench} />
    </div>
  );
}
