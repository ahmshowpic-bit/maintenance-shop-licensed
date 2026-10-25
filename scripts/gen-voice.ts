// Records the alert voice ONCE, on a developer machine with internet: one small mp3 per clip in frontend/public/voice/.
// The mp3 files are then shipped inside the app, so the shop's PC needs no internet, no Windows voice and no settings.
//
//   pip install edge-tts          (once; GitHub Actions does this for you, see .github/workflows/build-windows.yml)
//   npm run gen:voice             (female Egyptian voice: ar-EG-SalmaNeural)
//   npm run gen:voice -- ar-SA-ZariyahNeural     (another female voice; see `edge-tts --list-voices`)
//   npm run gen:voice -- ar-EG-SalmaNeural --force   (re-record everything)
//
// If ffmpeg is installed, leading/trailing silence is trimmed so the clips join into one natural sentence.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { CLIPS } from '../frontend/src/modules/notifications/lib/voiceClips';

const args = process.argv.slice(2);
const force = args.includes('--force');
const voice = args.find((a) => !a.startsWith('--')) ?? 'ar-EG-SalmaNeural';
const out = path.resolve('frontend', 'public', 'voice');
mkdirSync(out, { recursive: true });

const run = (cmd: string, a: string[]) => spawnSync(cmd, a, { encoding: 'utf8', shell: false });
const hasFfmpeg = run('ffmpeg', ['-version']).status === 0;
const edge = ['edge-tts', 'python -m edge_tts', 'py -m edge_tts', 'python3 -m edge_tts'].map((c) => c.split(' ')).find(([cmd, ...rest]) => run(cmd!, [...rest, '--help']).status === 0);
if (!edge) { console.error('edge-tts is not installed. Run:  python -m pip install edge-tts   (or double-click generate-voice.bat)'); process.exit(1); }
console.log(`voice: ${voice} · trim silence: ${hasFfmpeg ? 'yes' : 'no (install ffmpeg for tighter joins)'} · ${Object.keys(CLIPS).length} clips`);

let made = 0; const failed: string[] = [];
for (const [key, text] of Object.entries(CLIPS)) {
  const file = path.join(out, `${key}.mp3`);
  if (existsSync(file) && !force) continue;
  const [cmd, ...pre] = edge;
  const tmp = `${file}.tmp.mp3`;
  let r = run(cmd!, [...pre, '--voice', voice, '--rate=-5%', '--text', text, '--write-media', tmp]);
  for (let attempt = 1; attempt < 3 && (r.status !== 0 || !existsSync(tmp)); attempt++) r = run(cmd!, [...pre, '--voice', voice, '--rate=-5%', '--text', text, '--write-media', tmp]);   // the free service sometimes hiccups
  if (r.status !== 0 || !existsSync(tmp)) { failed.push(key); console.error(`✗ ${key}: ${r.stderr?.trim() ?? 'failed'}`); continue; }
  if (hasFfmpeg) {
    const trim = 'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,areverse';
    const t = run('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmp, '-af', trim, '-b:a', '48k', file]);
    rmSync(tmp, { force: true });
    if (t.status !== 0) { failed.push(key); console.error(`✗ ${key}: ffmpeg trim failed`); continue; }
  } else renameSync(tmp, file);
  made++;
  console.log(`✓ ${key}  ${text}`);
}
console.log(`\ndone: ${made} recorded, ${failed.length} failed → ${out}`);
process.exit(failed.length ? 1 : 0);
