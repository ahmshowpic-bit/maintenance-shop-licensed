import '@/styles/lock-backdrop.css';

/**
 * The lock-screen background: soft glows behind the logo and in the bottom corners, and thin circuit-board traces (a repair-shop touch) along the bottom
 * edge. Fully static (no animation, no blur filter) so it costs nothing to draw, and it never takes a click.
 */
const LEFT_TRACES = [
  'M0 190 H110 L150 150 H270 L306 114 H372',
  'M0 140 H56 L92 104 H170 V62 H250',
  'M0 214 H190 L226 178 H340',
  'M60 220 V176 L96 142 H140',
] as const;
const PADS: ReadonlyArray<readonly [number, number]> = [[372, 114], [250, 62], [340, 178], [140, 142]];

function Side() {
  return (
    <g>
      {LEFT_TRACES.map((d) => <path key={d} d={d} className="lk-trace" />)}
      {PADS.map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="4" className="lk-pad" />)}
    </g>
  );
}

export function LockBackdrop() {
  return (
    <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden" aria-hidden="true">
      <div className="lk-glow lk-glow-a" />
      <div className="lk-glow lk-glow-b" />
      <div className="lk-glow lk-glow-c" />
      <svg className="absolute inset-x-0 bottom-0 h-auto w-full" viewBox="0 0 1200 220" preserveAspectRatio="xMidYMax meet">
        <Side />
        <g transform="translate(1200 0) scale(-1 1)"><Side /></g>
      </svg>
    </div>
  );
}
