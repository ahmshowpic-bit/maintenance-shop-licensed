import type { AlertTone } from './alerts';

const KEY = 'alerts.sound';

export function soundEnabled(): boolean {
  try { return localStorage.getItem(KEY) !== '0'; } catch { return true; }
}
export function saveSoundEnabled(on: boolean): void {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* storage unavailable: keep the choice for this session only */ }
}

// ───────────── the chime ─────────────
// Generated on the fly (no sound files to ship, works offline on any PC): glassy bell notes, a soft echo for a little space.

let ctx: AudioContext | null = null;
let bus: AudioNode | null = null;

function audio(): AudioContext | null {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch { return null; }
}

/** One shared output: a gentle limiter, plus a quiet feedback echo that makes the bells ring out instead of stopping dead. */
function output(c: AudioContext): AudioNode {
  if (bus) return bus;
  const master = c.createGain();
  master.gain.value = 0.9;
  const limiter = c.createDynamicsCompressor();
  limiter.threshold.value = -14; limiter.ratio.value = 6;
  const echo = c.createDelay(1);
  echo.delayTime.value = 0.2;
  const feedback = c.createGain();
  feedback.gain.value = 0.3;
  const wet = c.createGain();
  wet.gain.value = 0.35;
  master.connect(limiter);
  master.connect(echo); echo.connect(feedback); feedback.connect(echo); echo.connect(wet); wet.connect(limiter);
  limiter.connect(c.destination);
  bus = master;
  return master;
}

/** A bell: the pitch plus two higher partials that fade faster, instant soft attack, long smooth decay. */
function bell(c: AudioContext, freq: number, start: number, dur: number, gain: number): void {
  const out = output(c);
  const t0 = c.currentTime + start;
  const partials: Array<[number, number, number]> = [[1, 1, 1], [2.01, 0.35, 0.55], [3.98, 0.12, 0.3]];   // ratio, level, decay share
  for (const [ratio, level, share] of partials) {
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'sine';
    o.frequency.value = freq * ratio;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain * level, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur * share);
    o.connect(g).connect(out);
    o.start(t0);
    o.stop(t0 + dur * share + 0.05);
  }
}

// note frequencies (Hz)
const G5 = 784, A5 = 880, C6 = 1047, D6 = 1175, E6 = 1319, G6 = 1568, C7 = 2093;

/**
 * Short and pleasant, and you can tell them apart without looking:
 * success = a bright rising arpeggio · warning = a «ding-dong» that comes back once · danger = an insistent two-note call, twice.
 */
export function playChime(tone: AlertTone): void {
  const c = audio();
  if (!c) return;
  if (tone === 'success') {
    bell(c, C6, 0, 0.9, 0.2); bell(c, E6, 0.11, 0.9, 0.2); bell(c, G6, 0.22, 1.0, 0.2); bell(c, C7, 0.34, 1.3, 0.16);
  } else if (tone === 'warning') {
    bell(c, E6, 0, 1.0, 0.24); bell(c, C6, 0.28, 1.2, 0.24);
    bell(c, E6, 0.85, 1.0, 0.2); bell(c, C6, 1.13, 1.4, 0.2);
  } else {
    bell(c, A5, 0, 0.8, 0.26); bell(c, D6, 0.17, 0.9, 0.26);
    bell(c, A5, 0.62, 0.8, 0.26); bell(c, D6, 0.79, 0.9, 0.26);
    bell(c, G5, 1.25, 1.4, 0.2); bell(c, D6, 1.25, 1.4, 0.16);
  }
}
