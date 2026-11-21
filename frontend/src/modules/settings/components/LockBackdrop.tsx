import '@/styles/lock-backdrop.css';

/**
 * The lock-screen background: soft glowing light that drifts slowly behind the logo, and thin circuit-board traces (a repair-shop touch) along the
 * bottom edge with a small pulse of light running over them. Purely decorative: it never takes a click, and it stands still for people who turned animations off.
 */
const LEFT_TRACES = [
  'M0 252 H120 L170 202 H330 L372 160 H480',
  'M0 190 H64 L104 150 H200 V92 H310',
  'M0 286 H236 L276 246 H430',
  'M70 300 V236 L112 194 H168',
] as const;
const PADS: ReadonlyArray<readonly [number, number]> = [[480, 160], [310, 92], [430, 246], [168, 194]];
const TIMING = [
  { dur: '7s', delay: '0s' },
  { dur: '9s', delay: '2.5s' },
  { dur: '8s', delay: '5s' },
  { dur: '6s', delay: '1.2s' },
] as const;

function Side() {
  return (
    <g>
      {LEFT_TRACES.map((d) => <path key={`b-${d}`} d={d} className="lk-trace" />)}
      {PADS.map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="4" className="lk-pad" />)}
      {LEFT_TRACES.map((d, i) => (
        <path key={`p-${d}`} d={d} pathLength={1000} className="lk-pulse" style={{ animationDuration: TIMING[i]!.dur, animationDelay: TIMING[i]!.delay }} />
      ))}
    </g>
  );
}

export function LockBackdrop() {
  return (
    <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden" aria-hidden="true">
      <div className="lk-blob lk-blob-a" />
      <div className="lk-blob lk-blob-b" />
      <div className="lk-blob lk-blob-c" />
      <svg className="absolute inset-x-0 bottom-0 h-[38%] w-full" viewBox="0 0 1200 300" preserveAspectRatio="xMidYMax slice">
        <Side />
        <g transform="translate(1200 0) scale(-1 1)"><Side /></g>
      </svg>
    </div>
  );
}
