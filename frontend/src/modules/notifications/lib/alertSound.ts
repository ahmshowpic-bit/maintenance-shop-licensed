import type { AlertTone } from './alerts';

const KEY = 'alerts.sound';

export function soundEnabled(): boolean {
  try { return localStorage.getItem(KEY) !== '0'; } catch { return true; }
}
export function saveSoundEnabled(on: boolean): void {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* storage unavailable: keep the choice for this session only */ }
}

let ctx: AudioContext | null = null;
export function audio(): AudioContext | null {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch { return null; }
}

function note(c: AudioContext, freq: number, start: number, dur: number, gain = 0.18): void {
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = 'sine';
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, c.currentTime + start);
  g.gain.exponentialRampToValueAtTime(gain, c.currentTime + start + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + start + dur);
  o.connect(g).connect(c.destination);
  o.start(c.currentTime + start);
  o.stop(c.currentTime + start + dur + 0.05);
}

/** A short pleasant chime, generated on the fly (no sound files to ship). Higher urgency = more notes. */
export function playChime(tone: AlertTone): void {
  const c = audio();
  if (!c) return;
  if (tone === 'success') { note(c, 784, 0, 0.35); note(c, 1047, 0.14, 0.45); }
  else if (tone === 'warning') { note(c, 659, 0, 0.3); note(c, 784, 0.16, 0.3); note(c, 988, 0.32, 0.5); }
  else { note(c, 880, 0, 0.25, 0.22); note(c, 660, 0.2, 0.25, 0.22); note(c, 880, 0.4, 0.25, 0.22); note(c, 1175, 0.6, 0.55, 0.22); }
}

/** Reads the sentence aloud when the machine has an Arabic voice installed; silently does nothing otherwise (the chime still plays). */
export function speakArabic(text: string): void {
  try {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const voice = synth.getVoices().find((v) => v.lang.toLowerCase().startsWith('ar'));
    if (!voice) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.voice = voice;
    u.lang = voice.lang;
    u.rate = 0.95;
    synth.speak(u);
  } catch { /* no speech support */ }
}
