import { Check, Clock, Heart, Moon, Search, Sparkles, TriangleAlert, Wrench, BellRing } from 'lucide-react';
import { memo, useMemo } from 'react';
import { cssPos, type Pos, type Say, type World } from './story';

/** Everything on the stage: the workbench, the counter with its bell, the shop door (with the shop name on a small sign), the lamp, the ball. */
const spot = (p: Pos, w: number): React.CSSProperties => ({ left: cssPos(p), width: `calc(var(--u) * ${w})`, marginLeft: `calc(var(--u) * ${-w / 2})` });

export const Bench = memo(function Bench({ phone, late, at }: { phone: World['bench']; late: number; at: Pos }) {
  const piles = Math.min(3, late);
  return (
    <div className="lm-prop" style={spot(at, 1.7)}>
      <svg viewBox="0 0 170 70">
        <rect x="8" y="44" width="6" height="26" fill="#2a3263" /><rect x="156" y="44" width="6" height="26" fill="#2a3263" />
        <rect x="36" y="44" width="76" height="14" rx="2" fill="#262d58" /><rect x="66" y="49" width="16" height="3" rx="1.5" fill="#5a639a" />
        <rect x="0" y="38" width="170" height="6" rx="2" fill="#3a4272" />
        <rect x="62" y="26" width="38" height="12" rx="2" fill="#b45309" /><path d="M72 26 v-4 h18 v4" fill="none" stroke="#d97706" strokeWidth="2" />
        <g>
          <ellipse cx="47" cy="37.5" rx="10" ry="1.8" fill="#161d3f" />
          <path d="M41 27 h12 l-1.6 10 h-8.8 z" fill="#f1f5f9" /><path d="M41.4 29.4 h11.2" stroke="#6d4c2f" strokeWidth="2.2" />
          <ellipse cx="47" cy="27" rx="6" ry="1.5" fill="#6d4c2f" stroke="#e2e8f0" strokeWidth="0.8" />
          <path d="M53 29 q4.5 0.5 3.2 4.4 q-1 2 -3.8 2" fill="none" stroke="#f1f5f9" strokeWidth="1.5" strokeLinecap="round" />
          <g fill="none" stroke="#a5b4fc" strokeWidth="1.1" strokeLinecap="round" opacity="0.7">
            <path d="M45 23 q-2 -3 0 -6 q2 -3 0 -6"><animate attributeName="opacity" values="0;0.8;0" dur="2.6s" repeatCount="indefinite" /><animateTransform attributeName="transform" type="translate" values="0 3;0 -4" dur="2.6s" repeatCount="indefinite" /></path>
            <path d="M49.5 23 q-2 -3 0 -6 q2 -3 0 -6"><animate attributeName="opacity" values="0;0.8;0" dur="2.6s" begin="1.1s" repeatCount="indefinite" /><animateTransform attributeName="transform" type="translate" values="0 3;0 -4" dur="2.6s" begin="1.1s" repeatCount="indefinite" /></path>
          </g>
        </g>
        {phone !== 'none' && (
          <g>
            <rect x="12" y="12" width="18" height="26" rx="3" fill="#161d3f" stroke="#a5b4fc" strokeWidth="1.5" />
            <rect x="15" y="16" width="12" height="18" rx="1.5" fill={phone === 'fixed' ? '#22c55e' : '#1b2340'} />
            {phone === 'broken' && <path d="M16 18 L22 26 L18 32 M22 26 L27 29" fill="none" stroke="#94a3b8" strokeWidth="1" />}
          </g>
        )}
        {Array.from({ length: piles }, (_, i) => (
          <g key={i}><rect x={122 + i * 14} y="20" width="11" height="18" rx="2.5" fill="#161d3f" stroke="#5a639a" strokeWidth="1.2" /><circle className="lm-led" cx={127.5 + i * 14} cy="25" r="2" fill="#f87171" /></g>
        ))}
      </svg>
    </div>
  );
});

export const Counter = memo(function Counter({ ready, take, counterPhone, ring, at }: { ready: number; take: boolean; counterPhone: boolean; ring: number; at: Pos }) {
  const shown = Math.max(0, Math.min(3, ready) - (take ? 1 : 0));
  return (
    <div className="lm-prop" style={spot(at, 1.9)}>
      <svg viewBox="0 0 190 64">
        <rect x="0" y="22" width="190" height="42" rx="4" fill="#2a3263" /><rect x="-4" y="18" width="198" height="8" rx="3" fill="#3a4272" />
        <rect x="14" y="34" width="162" height="2" fill="#3a4272" />
        <g key={ring} className={ring > 0 ? 'lm-bell' : ''}><path d="M16 18 a10 9 0 0 1 20 0 z" fill="#fbbf24" /><rect x="14" y="16.5" width="24" height="2" rx="1" fill="#d97706" /><circle cx="26" cy="7" r="1.8" fill="#d97706" /></g>
        {Array.from({ length: shown }, (_, i) => (
          <g key={i}><rect x={70 + i * 22} y="-2" width="15" height="20" rx="3" fill="#161d3f" stroke="#a5b4fc" strokeWidth="1.3" /><rect x={72.5 + i * 22} y="1" width="10" height="14" rx="1.5" fill="#22c55e" /></g>
        ))}
        {counterPhone && <g><rect x="140" y="-2" width="15" height="20" rx="3" fill="#161d3f" stroke="#a5b4fc" strokeWidth="1.3" /><rect x="142.5" y="1" width="10" height="14" rx="1.5" fill="#22c55e" /></g>}
      </svg>
    </div>
  );
});

export const Lamp = memo(function Lamp({ on, at }: { on: boolean; at: Pos }) {
  return (
    <>
      <div className="lm-glow" style={{ left: cssPos(at), opacity: on ? 1 : 0 }} />
      <div className="lm-prop" style={spot(at, 0.32)}>
        <svg viewBox="0 0 40 130"><ellipse cx="20" cy="126" rx="14" ry="4" fill="#2a3263" /><rect x="18" y="30" width="4" height="96" fill="#3a4272" />
          <polygon points="6,30 34,30 28,8 12,8" fill={on ? '#fbbf24' : '#6b5a2a'} /><circle cx="20" cy="92" r="3" fill={on ? '#fde68a' : '#8b93b8'} /></svg>
      </div>
    </>
  );
});

/** A potted plant: a calm green touch for the empty side of the stage. The leaves sway very slowly. */
export const Plant = memo(function Plant({ at, w = 0.55 }: { at: Pos; w?: number }) {
  return (
    <div className="lm-prop" style={spot(at, w)}>
      <svg viewBox="0 0 60 100">
        <ellipse cx="30" cy="96" rx="19" ry="3.5" fill="#161d3f" />
        <g>
          <animateTransform attributeName="transform" type="rotate" values="-1.8 30 66;1.8 30 66;-1.8 30 66" dur="6s" repeatCount="indefinite" />
          <path d="M30 66 C30 50 28 36 30 14" fill="none" stroke="#1f6b45" strokeWidth="2.2" strokeLinecap="round" />
          <path d="M30 14 C21 20 20 32 30 40 C40 32 39 20 30 14 z" fill="#2f9e63" />
          <path d="M30 60 C14 60 6 48 8 36 C22 36 30 46 30 60 z" fill="#1f7a4d" />
          <path d="M30 56 C46 56 54 44 52 32 C38 32 30 42 30 56 z" fill="#2a8c58" />
          <path d="M30 66 C20 64 14 58 13 52 C22 52 28 58 30 66 z" fill="#2f9e63" />
          <path d="M30 66 C40 64 46 58 47 52 C38 52 32 58 30 66 z" fill="#1f7a4d" />
        </g>
        <path d="M12 66 h36 l-4.5 28 a3 3 0 0 1 -3 2.5 h-21 a3 3 0 0 1 -3 -2.5 z" fill="#b45309" />
        <rect x="10" y="63" width="40" height="6" rx="2.5" fill="#d97706" />
        <path d="M19 78 h22" stroke="#92400e" strokeWidth="1.4" strokeLinecap="round" opacity="0.7" />
      </svg>
    </div>
  );
});

/** A small parts cabinet (the shop's stock): four drawers with label plates, one pulled out with a few spare parts showing. */
export const Drawers = memo(function Drawers({ at, w = 0.75 }: { at: Pos; w?: number }) {
  const rows = [8, 27, 46, 65];
  return (
    <div className="lm-prop" style={spot(at, w)}>
      <svg viewBox="0 0 64 92">
        <ellipse cx="32" cy="89" rx="26" ry="3" fill="#161d3f" />
        <rect x="8" y="80" width="6" height="8" rx="1.5" fill="#1b2340" /><rect x="50" y="80" width="6" height="8" rx="1.5" fill="#1b2340" />
        <rect x="4" y="4" width="56" height="78" rx="4" fill="#2a3263" />
        <rect x="2" y="1" width="60" height="7" rx="3" fill="#3a4272" />
        {rows.map((y, i) => {
          const open = i === 1;
          const dy = open ? 6 : 0;
          return (
            <g key={y}>
              {open && (
                <g>
                  <rect x="8" y={y + 1} width="48" height="8" rx="1.5" fill="#0f1330" />
                  <rect x="12" y={y + 3} width="9" height="6" rx="1.5" fill="#22c55e" />
                  <rect x="24" y={y + 4} width="7" height="5" rx="1.5" fill="#f87171" />
                  <rect x="34" y={y + 3} width="11" height="6" rx="1.5" fill="#38bdf8" />
                  <rect x="47" y={y + 5} width="6" height="4" rx="1" fill="#fbbf24" />
                </g>
              )}
              <rect x="8" y={y + 1 + dy} width="48" height="16" rx="2.5" fill="#262d58" stroke="#3a4272" strokeWidth="1" />
              <rect x="22" y={y + 4 + dy} width="20" height="5" rx="1.5" fill="#d97706" opacity="0.85" />
              <rect x="26" y={y + 11 + dy} width="12" height="3" rx="1.5" fill="#5a639a" />
            </g>
          );
        })}
      </svg>
    </div>
  );
});

export const Ball = memo(function Ball({ ball }: { ball: World['ball'] }) {
  if (!ball) return null;
  return (
    <div className="lm-ball" style={{ transform: `translate3d(${cssPos(ball.p)}, 0, 0)` }}><span key={ball.k} className="lm-hop" /></div>
  );
});

const ICONS: Record<Say, React.ComponentType<{ size?: number; strokeWidth?: number }>> = {
  heart: Heart, check: Check, sparkles: Sparkles, search: Search, alert: TriangleAlert, bell: BellRing, zzz: Moon, clock: Clock, wrench: Wrench,
};
export const Bubble = memo(function Bubble({ say }: { say: Say }) {
  const Icon = ICONS[say];
  return <span className="lm-say" data-say={say}><Icon size={16} strokeWidth={2.4} /></span>;
});

export const Confetti = memo(function Confetti() {
  const pieces = useMemo(() => Array.from({ length: 18 }, (_, i) => ({
    dx: Math.round((Math.random() - 0.5) * 200), rot: Math.round(Math.random() * 720 - 360), delay: Math.round(Math.random() * 180),
    c: ['#fbbf24', '#f87171', '#5eead4', '#a5b4fc', '#f9a8d4', '#86efac'][i % 6]!,
  })), []);
  return (
    <span className="lm-confetti" aria-hidden="true">
      {pieces.map((p, i) => <i key={i} style={{ '--dx': `${p.dx}px`, '--rot': `${p.rot}deg`, '--c': p.c, animationDelay: `${p.delay}ms` } as React.CSSProperties} />)}
    </span>
  );
});
