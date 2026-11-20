import { Bench, Cactus, Lamp, Plant } from './Props';
import { A, at, baseWorld } from './story';

/**
 * The lock-screen stage: a quiet little still world behind the lock UI (it never blocks a click).
 * No robot, charger or door: the lamp and the workbench (with a cup of coffee) on one side, a small group of plants (two leafy ones and a cactus) on the other to balance them.
 * The late count still shows on the bench.
 */
const LAMP_AT = at(9);
const PLANT_AT = at(92);
const PLANT2_AT = at(86.5);
const CACTUS_AT = at(83);

export function LockMascotStage({ counts }: { counts: { ready: number; late: number } | null }) {
  const c = counts ?? { ready: 0, late: 0 };
  const world = { ...baseWorld(true), bench: 'broken' as const };
  return (
    <div className="lm-stage" data-dark="0" aria-hidden="true">
      <Lamp on={world.lamp} at={LAMP_AT} />
      <div className="lm-floor" />
      <Plant at={PLANT_AT} w={0.8} />
      <Plant at={PLANT2_AT} w={0.5} />
      <Cactus at={CACTUS_AT} />
      <Bench phone={world.bench} late={c.late} at={A.bench} />
    </div>
  );
}
