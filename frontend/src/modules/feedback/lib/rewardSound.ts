import { audio, soundEnabled } from '@/modules/notifications/lib/alertSound';
import type { Reward } from './classify';

type Ctx = AudioContext;
interface NoteOpts { type?: OscillatorType; gain?: number; slideTo?: number; lowpass?: number }

function tone(c: Ctx, freq: number, at: number, dur: number, o: NoteOpts = {}): void {
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = o.type ?? 'sine';
  const t0 = c.currentTime + at;
  osc.frequency.setValueAtTime(freq, t0);
  if (o.slideTo) osc.frequency.exponentialRampToValueAtTime(o.slideTo, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(o.gain ?? 0.16, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  let node: AudioNode = osc;
  if (o.lowpass) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.lowpass; osc.connect(f); node = f; }
  node.connect(g).connect(c.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

/** A bell: the note plus two inharmonic overtones, which is what makes it sound like metal instead of a beep. */
function bell(c: Ctx, freq: number, at: number, dur: number, gain = 0.14): void {
  tone(c, freq, at, dur, { gain });
  tone(c, freq * 2.76, at, dur * 0.55, { gain: gain * 0.35 });
  tone(c, freq * 5.4, at, dur * 0.25, { gain: gain * 0.15 });
}

function noise(c: Ctx, at: number, dur: number, center: number, gain: number): void {
  const n = Math.floor(c.sampleRate * dur);
  const buf = c.createBuffer(1, n, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const src = c.createBufferSource();
  src.buffer = buf;
  const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = center; f.Q.value = 1.2;
  const g = c.createGain(); g.gain.value = gain;
  src.connect(f).connect(g).connect(c.destination);
  src.start(c.currentTime + at);
}

const SOUNDS: Record<Reward, (c: Ctx) => void> = {
  // something new was added: a bubbly "pop" and a bright ding
  add: (c) => {
    tone(c, 380, 0, 0.09, { slideTo: 900, gain: 0.14 });
    bell(c, 1319, 0.07, 0.5, 0.12);
  },
  // a device was taken in: a friendly rising marimba run
  receive: (c) => {
    [523, 659, 784, 1047].forEach((f, i) => tone(c, f, i * 0.085, 0.4, { type: 'triangle', gain: 0.17, lowpass: 3200 }));
    bell(c, 1568, 0.3, 0.55, 0.07);
  },
  // the device is repaired: a two-note "ding-dong" doorbell
  ready: (c) => {
    bell(c, 784, 0, 0.55, 0.15);
    bell(c, 1047, 0.2, 0.8, 0.15);
  },
  // money moved: a quick coin
  money: (c) => {
    noise(c, 0, 0.04, 6000, 0.05);
    tone(c, 1976, 0, 0.14, { type: 'square', gain: 0.05, lowpass: 5000 });
    tone(c, 2637, 0.07, 0.45, { type: 'square', gain: 0.05, lowpass: 6000 });
    bell(c, 2637, 0.07, 0.4, 0.07);
  },
  // handed back to the customer: the big reward: cash-register "ka-ching" + a victory run + sparkle
  deliver: (c) => {
    noise(c, 0, 0.12, 3500, 0.22);                      // "ka"
    bell(c, 2093, 0.07, 1.1, 0.16);                    // "ching"
    [523, 659, 784, 1047, 1319].forEach((f, i) => tone(c, f, 0.16 + i * 0.075, 0.5, { type: 'triangle', gain: 0.15, lowpass: 3600 }));
    for (let i = 0; i < 7; i++) tone(c, 2800 + Math.random() * 1800, 0.55 + i * 0.07, 0.18, { gain: 0.035 });   // sparkle
  },
};

export function playReward(kind: Reward): void {
  if (!soundEnabled()) return;
  const c = audio();
  if (!c) return;
  try { SOUNDS[kind](c); } catch { /* sound is a bonus; never get in the way of the work */ }
}
