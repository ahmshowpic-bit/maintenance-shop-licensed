import type { AlertTone } from './alerts';
import { PAUSE } from './voiceClips';

const KEY = 'alerts.sound';

export function soundEnabled(): boolean {
  try { return localStorage.getItem(KEY) !== '0'; } catch { return true; }
}
export function saveSoundEnabled(on: boolean): void {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* storage unavailable: keep the choice for this session only */ }
}

let ctx: AudioContext | null = null;
function audio(): AudioContext | null {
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

// ───────────── the spoken voice ─────────────
// Plan A: chain the pre-recorded female-voice clips (public/voice/*.mp3). Works on every PC, offline, nothing to install.
// Plan B (a clip is missing or cannot load): the Windows voice, preferring a female Arabic one.

let run = 0;                                         // a newer sentence cancels the older one
let playing: HTMLAudioElement | null = null;
const clipCache = new Map<string, HTMLAudioElement>();

const clipUrl = (key: string) => `${import.meta.env.BASE_URL}voice/${key}.mp3`;

function loadClip(key: string): Promise<HTMLAudioElement | null> {
  const hit = clipCache.get(key);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve) => {
    const a = new Audio();
    a.preload = 'auto';
    const done = (ok: boolean) => { clearTimeout(t); a.oncanplaythrough = null; a.onerror = null; if (ok) clipCache.set(key, a); resolve(ok ? a : null); };
    const t = setTimeout(() => done(false), 3000);
    a.oncanplaythrough = () => done(true);
    a.onerror = () => done(false);
    a.src = clipUrl(key);
    a.load();
  });
}

function playClip(a: HTMLAudioElement): Promise<void> {
  return new Promise((resolve, reject) => {
    a.currentTime = 0;
    playing = a;
    a.onended = () => resolve();
    a.onerror = () => reject(new Error('clip failed'));
    a.play().catch(reject);
  });
}

/** Plays the clips one after another. Returns false when any clip is missing/unplayable (nothing is played in that case if it is known upfront). */
async function speakClips(clips: string[], id: number): Promise<boolean> {
  const loaded = await Promise.all(clips.map((k) => (k === PAUSE ? Promise.resolve('pause' as const) : loadClip(k))));
  if (loaded.some((a) => !a)) return false;
  for (const a of loaded) {
    if (id !== run) return true;                      // superseded by a newer sentence: stop quietly
    if (a === 'pause') await new Promise((r) => setTimeout(r, 600));
    else await playClip(a as HTMLAudioElement);
  }
  return true;
}

/** Chromium/Electron load the voice list asynchronously: getVoices() is [] until «voiceschanged» fires, so wait for it (max 2s). */
const FEMALE = /hoda|salma|zariyah|laila|hala|sara|female|هدى|سلمى/i;
const MALE = /naayf|shakir|hamed|maged|male\b/i;
function systemVoice(synth: SpeechSynthesis): Promise<SpeechSynthesisVoice | null> {
  const find = () => {
    const ar = synth.getVoices().filter((v) => v.lang.toLowerCase().replace('_', '-').startsWith('ar'));
    return ar.find((v) => FEMALE.test(v.name)) ?? ar.find((v) => !MALE.test(v.name)) ?? ar[0] ?? null;
  };
  const now = find();
  if (now || synth.getVoices().length > 0) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => { synth.removeEventListener('voiceschanged', done); clearTimeout(t); resolve(find()); };
    const t = setTimeout(done, 2000);
    synth.addEventListener('voiceschanged', done);
  });
}

async function speakSystem(text: string): Promise<void> {
  try {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const voice = await systemVoice(synth);
    if (!voice) { console.warn('speak: no recorded clips and no Arabic system voice'); return; }
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.voice = voice;
    u.lang = voice.lang;
    u.rate = 0.95;
    u.pitch = 1.1;
    u.onerror = (e) => console.warn('speak (system voice) failed:', e.error);
    synth.resume();                                   // a paused engine stays silent forever
    synth.speak(u);
  } catch { /* no speech support */ }
}

/** Says an alert (or several, see combineAlerts) aloud. Never throws; the chime has already played, so silence is the worst case. */
export function speakAlert(alert: { speech: string; clips: string[] }): void {
  const id = ++run;
  try { playing?.pause(); window.speechSynthesis?.cancel(); } catch { /* nothing playing */ }
  void (async () => {
    await new Promise((r) => setTimeout(r, 700));      // let the chime finish first, then talk
    if (id !== run) return;
    try {
      if (await speakClips(alert.clips, id)) return;
    } catch (e) { console.warn('speak: clip playback failed, using the system voice', e); }
    if (id === run) await speakSystem(alert.speech);
  })();
}
