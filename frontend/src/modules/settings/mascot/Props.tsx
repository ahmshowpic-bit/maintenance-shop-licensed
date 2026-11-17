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

export const Door = memo(function Door({ open, glow, at, shopName }: { open: boolean; glow: boolean; at: Pos; shopName: string }) {
  const label = shopName.trim() || 'الورشة';      // the full shop name from the settings, never shortened: the sign grows (to the left) to hold it
  return (
    <div className="lm-prop" style={spot(at, 0.95)}>
      <div dir="auto" style={{
        position: 'absolute', right: 'calc(var(--u) * -0.05)', bottom: '100%', marginBottom: 'calc(var(--u) * 0.04)', width: 'max-content', maxWidth: '70vw',
        padding: 'calc(var(--u) * 0.035) calc(var(--u) * 0.09)', borderRadius: 'calc(var(--u) * 0.06)', background: '#161d3f', border: '1px solid #3a4272',
        color: '#c7cdf0', fontWeight: 700, fontSize: 'max(11px, calc(var(--u) * 0.1))', lineHeight: 1.35, textAlign: 'center', whiteSpace: 'normal',
      }}>{label}</div>
      <svg viewBox="0 0 95 130">
        <rect x="4" y="6" width="87" height="124" fill="#0a0f22" stroke="#3a4272" strokeWidth="2" />
        <rect x="8" y="10" width="79" height="120" fill="#f5c46b" opacity={glow ? 0.4 : 0.16} />
        {glow && <g className="lm-led" fill="none" stroke="#fde68a" strokeWidth="2"><circle cx="47" cy="70" r="12" /><path d="M47 52 v-6 M47 94 v6 M29 70 h-6 M65 70 h6" /></g>}
        <g className="lm-door" data-open={open ? '1' : '0'}>
          <rect x="8" y="10" width="79" height="120" fill="#4f46e5" stroke="#818cf8" strokeWidth="1.5" />
          <rect x="16" y="20" width="63" height="40" rx="3" fill="none" stroke="#818cf8" strokeWidth="1" opacity="0.6" />
          <circle cx="20" cy="76" r="4" fill="#fbbf24" />
        </g>
      </svg>
    </div>
  );
});

export const Lamp = memo(function Lamp({ on, at }: { on: boolean; at: Pos }) {
  return (
    <>
      <div className="lm-glow" style={{ left: cssPos(at), opacity: on ? 1 : 0 }} />
      <div className="lm-prop" style={spot(at, 0.4)}>
        <svg viewBox="0 0 40 130"><ellipse cx="20" cy="126" rx="14" ry="4" fill="#2a3263" /><rect x="18" y="30" width="4" height="96" fill="#3a4272" />
          <polygon points="6,30 34,30 28,8 12,8" fill={on ? '#fbbf24' : '#6b5a2a'} /><circle cx="20" cy="92" r="3" fill={on ? '#fde68a' : '#8b93b8'} /></svg>
      </div>
    </>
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
